const { describe, it } = require('node:test');
const assert = require('node:assert/strict');

const {
  createDiscordDbLogger,
  CHANNEL_ENV_MAP,
  buildAvatarUrl,
  buildBannerUrl,
} = require('../lib/discordDbLogger');

const {
  evaluateOcrPasses,
  extractAmountsPaise,
  extractTransactionIds,
  checkPayeeMatch,
  extractTimestampMs,
} = require('../lib/paymentProofVerifier');

describe('lib/discordDbLogger', () => {
  it('buildAvatarUrl and buildBannerUrl handle null, static png, and animated a_ gif hashes', () => {
    assert.equal(buildAvatarUrl(null, 'abc'), null);
    assert.equal(buildAvatarUrl('123', null), null);
    assert.equal(
      buildAvatarUrl('123', 'abc123'),
      'https://cdn.discordapp.com/avatars/123/abc123.png?size=256'
    );
    assert.equal(
      buildAvatarUrl('123', 'a_abc123'),
      'https://cdn.discordapp.com/avatars/123/a_abc123.gif?size=256'
    );

    assert.equal(buildBannerUrl('123', ''), null);
    assert.equal(
      buildBannerUrl('123', 'ban1'),
      'https://cdn.discordapp.com/banners/123/ban1.png?size=512'
    );
    assert.equal(
      buildBannerUrl('123', 'a_ban1'),
      'https://cdn.discordapp.com/banners/123/a_ban1.gif?size=512'
    );
  });

  it('dispatches embeds to all 7 configured database channels', async () => {
    const sent = [];
    const fakeDiscord = {
      isReady: () => true,
      channels: {
        cache: new Map(),
        async fetch(id) {
          return {
            id,
            async send(payload) {
              sent.push({ id, payload });
            },
          };
        },
      },
    };

    const originalEnv = {};
    for (const [key, envName] of Object.entries(CHANNEL_ENV_MAP)) {
      originalEnv[envName] = process.env[envName];
      process.env[envName] = `unit-test-${key}`;
    }

    try {
      const logger = createDiscordDbLogger({ discord: fakeDiscord });

      logger.logAuthorizedUser({
        discordUserId: '1001',
        username: 'chai_user',
        displayName: 'Chai User',
        avatarHash: 'av1',
        bannerHash: 'a_ban1',
        authorizedAt: '2026-12-08T10:00:00.000Z',
        isReauthorization: false,
        scope: 'identify',
      });
      logger.logUserProfile({
        discordUserId: '1001',
        username: 'chai_user',
        displayName: 'Chai User',
        avatarHash: 'av1',
        bannerHash: null,
        updatedAt: '2026-12-08T10:00:00.000Z',
        changedFields: ['avatar', 'displayName'],
      });
      logger.logAuthorizationEvent({
        eventType: 'First authorization',
        discordUserId: '1001',
        username: 'chai_user',
        scope: 'identify',
        details: 'OK',
      });
      logger.logAccessEvent({
        action: 'Dashboard login',
        adminId: 'Owner',
        ip: '127.0.0.1',
        success: true,
      });
      logger.logUnauthorizedAttempt({
        discordUserId: null,
        reason: 'User cancelled',
        errorDescription: 'access_denied',
      });
      logger.logReturningUser({
        discordUserId: '1001',
        username: 'chai_user',
        visitorId: 'vid_1',
        firstVisitAt: '2026-12-01T00:00:00.000Z',
        latestVisitAt: '2026-12-08T10:00:00.000Z',
        totalVisits: 3,
        totalAuthorizations: 2,
      });
      logger.logProfileAccessReport({
        discordUserId: '1001',
        username: 'chai_user',
        usernameRetrieved: true,
        avatarRetrieved: true,
        bannerRetrieved: false,
        scope: 'identify',
        timestamp: '2026-12-08T10:00:00.000Z',
      });

      await new Promise((r) => setTimeout(r, 40));

      assert.equal(sent.length, 7);
      assert.deepEqual(
        sent.map((s) => s.id),
        [
          'unit-test-authorizedUsers',
          'unit-test-userProfiles',
          'unit-test-authorizationLogs',
          'unit-test-accessLogs',
          'unit-test-unauthorizedLogs',
          'unit-test-returningUsersLogs',
          'unit-test-profileAccessLogs',
        ]
      );
      const reportDesc = sent[6].payload.embeds[0].data.description;
      assert.match(reportDesc, /PROFILE ACCESS REPORT/);
      assert.match(reportDesc, /- Username: Retrieved/);
      assert.match(reportDesc, /- Avatar: Retrieved/);
      assert.match(reportDesc, /- Banner: Not available/);
    } finally {
      for (const [envName, val] of Object.entries(originalEnv)) {
        if (val === undefined) delete process.env[envName];
        else process.env[envName] = val;
      }
    }
  });

  it('skips sending safely when discord is not ready or channel ID is empty, and invokes onSendError on failure', async () => {
    const errors = [];
    const envKey = CHANNEL_ENV_MAP.accessLogs;
    const prev = process.env[envKey];
    const prevProfiles = process.env[CHANNEL_ENV_MAP.userProfiles];
    const prevReport = process.env[CHANNEL_ENV_MAP.profileAccessLogs];

    try {
      process.env[envKey] = '';
      process.env[CHANNEL_ENV_MAP.userProfiles] = 'chan-profiles';
      process.env[CHANNEL_ENV_MAP.profileAccessLogs] = 'chan-report';
      const notReadyLogger = createDiscordDbLogger({
        discord: { isReady: () => false },
        onSendError: (...args) => errors.push(args),
      });
      const skipped1 = await notReadyLogger.sendToChannel('accessLogs', { content: 'hi' });
      assert.equal(skipped1, false);

      process.env[envKey] = 'chan-err';
      const skipped2 = await notReadyLogger.sendToChannel('accessLogs', { content: 'hi' });
      assert.equal(skipped2, false);

      const failingLogger = createDiscordDbLogger({
        discord: {
          isReady: () => true,
          channels: {
            cache: new Map(),
            async fetch() {
              throw new Error('Missing Access');
            },
          },
        },
        onSendError: (key, id, err) => errors.push({ key, id, msg: err.message }),
      });

    const ok = await failingLogger.sendToChannel('accessLogs', { content: 'hi' });
      assert.equal(ok, false);
      assert.equal(errors.length, 1);
      assert.equal(errors[0].key, 'accessLogs');
      assert.equal(errors[0].id, 'chan-err');
      assert.equal(errors[0].msg, 'Missing Access');

      // Invalid timestamps, non-array changedFields, and triple-backtick usernames must not throw
      const sentPayloads = [];
      const captureLogger = createDiscordDbLogger({
        discord: {
          isReady: () => true,
          channels: {
            cache: new Map(),
            async fetch() {
              return { async send(p) { sentPayloads.push(p); } };
            },
          },
        },
      });
      assert.doesNotThrow(() => {
        captureLogger.logUserProfile({
          discordUserId: '1002',
          username: 'bad```name',
          displayName: 'Bad',
          updatedAt: 'not-a-date',
          changedFields: 'not-an-array',
        });
        captureLogger.logProfileAccessReport({
          discordUserId: '1002',
          username: 'bad```name',
          usernameRetrieved: true,
          avatarRetrieved: false,
          bannerRetrieved: false,
          timestamp: 'invalid-date',
        });
      });
      await new Promise((r) => setTimeout(r, 30));
      assert.equal(sentPayloads.length, 2);
      const desc = sentPayloads[1].embeds[0].data.description;
      assert.ok(!desc.includes('bad```name'), 'Backticks inside code block should be neutralized');
    } finally {
      if (prev === undefined) delete process.env[envKey];
      else process.env[envKey] = prev;
      if (prevProfiles === undefined) delete process.env[CHANNEL_ENV_MAP.userProfiles];
      else process.env[CHANNEL_ENV_MAP.userProfiles] = prevProfiles;
      if (prevReport === undefined) delete process.env[CHANNEL_ENV_MAP.profileAccessLogs];
      else process.env[CHANNEL_ENV_MAP.profileAccessLogs] = prevReport;
    }
  });
});

describe('lib/paymentProofVerifier', () => {
  const NOW_MS = Date.UTC(2026, 11, 8, 12, 0, 0); // 8 Dec 2026 17:30 IST

  it('verifies a complete matching receipt pass', () => {
    const res = evaluateOcrPasses(
      [
        {
          name: 'orig',
          text: [
            'Google Pay',
            'Completed',
            'Rs. 99.00',
            'Paid to 9947432711@fam',
            'UPI transaction ID: 670738774894',
            '8 Dec 2026, 5:20 pm',
          ].join('\n'),
        },
      ],
      {
        expectedPaise: 9900,
        configuredUpiId: '9947432711@fam',
        proofHash: 'hash_ok_1',
        existingOrders: {},
        currentOrderId: 'order_1',
        nowMs: NOW_MS,
      }
    );

    assert.equal(res.verified, true);
    assert.equal(res.statusOk, true);
    assert.equal(res.amountMatched, true);
    assert.deepEqual(res.detectedAmounts, [9900]);
    assert.equal(res.utr, '670738774894');
    assert.equal(res.payee.matched, true);
    assert.equal(res.timestampStale, false);
    assert.deepEqual(res.failures, []);
  });

  it('rejects negative/failed status even when amount, UTR, and payee match', () => {
    const res = evaluateOcrPasses(
      [
        {
          name: 'orig',
          text: 'Payment Failed\nRs. 49.00\nPaid to shop@upi\nUTR: 123456789012\n8 Dec 2026, 5:20 pm',
        },
      ],
      {
        expectedPaise: 4900,
        configuredUpiId: 'shop@upi',
        proofHash: 'hash_fail_1',
        existingOrders: {},
        currentOrderId: 'order_fail',
        nowMs: NOW_MS,
      }
    );

    assert.equal(res.verified, false);
    assert.equal(res.statusOk, false);
    assert.ok(res.failures.some((f) => /failed\/pending/i.test(f)));
  });

  it('rejects mismatched amounts and ignores timestamps/dates/durations when extracting amounts', () => {
    const amounts = extractAmountsPaise([
      {
        name: 'orig',
        text: 'Paid at 05:16 pm on 7th Dec 26\nCompleted in 1.23 Seconds\n07/12/2026\n₹49.00',
      },
    ]);
    assert.deepEqual(amounts, [4900]);

    const heroFirst = extractAmountsPaise([
      { name: 'heroAmount', text: '₹1' },
      { name: 'orig', text: '₹49.00' },
    ]);
    assert.deepEqual(heroFirst, [100]);

    const res = evaluateOcrPasses(
      [{ name: 'orig', text: 'Completed\n₹49.00\nPaid to shop@upi\nUTR: 123456789012\n8 Dec 2026, 5:20 pm' }],
      {
        expectedPaise: 9900,
        configuredUpiId: 'shop@upi',
        proofHash: 'hash_wrong_amt',
        existingOrders: {},
        currentOrderId: 'order_wrong_amt',
        nowMs: NOW_MS,
      }
    );
    assert.equal(res.verified, false);
    assert.equal(res.amountMatched, false);
  });

  it('prevents duplicate UTR and duplicate screenshot replay against active orders, while ignoring rejected/awaiting orders', () => {
    const pass = [
      { name: 'orig', text: 'Completed\nRs. 29.00\nPaid to shop@upi\nUTR: 987654321098\n8 Dec 2026, 5:20 pm' },
    ];

    const replayUtr = evaluateOcrPasses(pass, {
      expectedPaise: 2900,
      configuredUpiId: 'shop@upi',
      proofHash: 'new_hash',
      existingOrders: {
        ord_prev: { orderId: 'ord_prev', status: 'fulfilled', utr: '987654321098', proofHash: 'old_hash' },
      },
      currentOrderId: 'ord_cur',
      nowMs: NOW_MS,
    });
    assert.equal(replayUtr.verified, false);
    assert.equal(replayUtr.duplicateUtr, true);

    const replayImg = evaluateOcrPasses(pass, {
      expectedPaise: 2900,
      configuredUpiId: 'shop@upi',
      proofHash: 'same_hash',
      existingOrders: {
        ord_prev: { orderId: 'ord_prev', status: 'proof_submitted', utr: '111122223333', proofHash: 'same_hash' },
      },
      currentOrderId: 'ord_cur',
      nowMs: NOW_MS,
    });
    assert.equal(replayImg.verified, false);
    assert.equal(replayImg.duplicateImage, true);

    const ignoredRejected = evaluateOcrPasses(pass, {
      expectedPaise: 2900,
      configuredUpiId: 'shop@upi',
      proofHash: 'same_hash',
      existingOrders: {
        ord_rej: { orderId: 'ord_rej', status: 'rejected', utr: '987654321098', proofHash: 'same_hash' },
        ord_wait: { orderId: 'ord_wait', status: 'awaiting_payment', utr: '987654321098', proofHash: 'same_hash' },
      },
      currentOrderId: 'ord_cur',
      nowMs: NOW_MS,
    });
    assert.equal(ignoredRejected.verified, true);
  });

  it('detects stale (>24h) and future (>15m) receipt timestamps across supported date formats', () => {
    const p1 = extractTimestampMs('8 Dec 2026, 5:20 pm');
    const p2 = extractTimestampMs('05:20 pm on 08 Dec 2026');
    const p3 = extractTimestampMs('Dec 8, 2026, 5:20 pm');
    const p4 = extractTimestampMs('08/12/2026 17:20');
    assert.equal(p1, p2);
    assert.equal(p2, p3);
    assert.equal(p3, p4);

    // Must not confuse "12:30 pm" hour digits ("12") for year 2012
    const noYearConfusion = extractTimestampMs('8 Dec 12:30 pm');
    const expectedYear = new Date().getUTCFullYear();
    const expectedMs = Date.UTC(expectedYear, 11, 8, 12, 30, 0) - 5.5 * 3600 * 1000;
    assert.equal(noYearConfusion, expectedMs);

    // Must reject impossible calendar dates like Feb 31
    assert.equal(extractTimestampMs('31 Feb 2026, 5:00 pm'), null);

    const stale = evaluateOcrPasses(
      [{ name: 'orig', text: 'Completed\nRs. 29.00\nPaid to shop@upi\nUTR: 987654321098\n6 Dec 2026, 1:00 pm' }],
      {
        expectedPaise: 2900,
        configuredUpiId: 'shop@upi',
        proofHash: 'h_stale',
        existingOrders: {},
        currentOrderId: 'ord_stale',
        nowMs: NOW_MS,
      }
    );
    assert.equal(stale.verified, false);
    assert.equal(stale.timestampStale, true);

    const future = evaluateOcrPasses(
      [{ name: 'orig', text: 'Completed\nRs. 29.00\nPaid to shop@upi\nUTR: 987654321098\n9 Dec 2026, 5:20 pm' }],
      {
        expectedPaise: 2900,
        configuredUpiId: 'shop@upi',
        proofHash: 'h_future',
        existingOrders: {},
        currentOrderId: 'ord_future',
        nowMs: NOW_MS,
      }
    );
    assert.equal(future.verified, false);
    assert.equal(future.timestampStale, true);
  });

  it('validates payee UPI matching, two-column To/From handling, and @Qupi OCR normalization', () => {
    const twoCol = checkPayeeMatch(
      [{ name: 'orig', text: 'To UPI ID From UPI ID\n9947432711@fam sender@okaxis' }],
      '9947432711@fam'
    );
    assert.equal(twoCol.matched, true);

    const qUpi = checkPayeeMatch(
      [{ name: 'inv', text: 'Paid to 8281286821@Qupi' }],
      '8281286821@upi'
    );
    assert.equal(qUpi.matched, true);

    const mismatch = checkPayeeMatch(
      [{ name: 'orig', text: 'Paid to someoneelse@okicici' }],
      '8281286821@upi'
    );
    assert.equal(mismatch.status, 'mismatch');
    assert.equal(mismatch.matched, false);

    const unconfigured = checkPayeeMatch([{ name: 'orig', text: 'Paid to a@upi' }], '');
    assert.equal(unconfigured.status, 'unconfigured');
  });

  it('extracts transaction IDs from labelled and unlabelled formats', () => {
    const ids = extractTransactionIds('Transaction ID Date & Time\n171628254427\nRef No: ABC123456789');
    assert.ok(ids.includes('171628254427'));
    assert.ok(ids.includes('ABC123456789'));
  });
});
