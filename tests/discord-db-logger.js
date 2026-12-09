const assert = require('assert');
const { createDiscordDbLogger, CHANNEL_ENV_MAP } = require('../lib/discordDbLogger');

async function run() {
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

  // Point all 7 env vars to distinct test channel IDs
  const originalEnv = {};
  for (const [key, envName] of Object.entries(CHANNEL_ENV_MAP)) {
    originalEnv[envName] = process.env[envName];
    process.env[envName] = `test-${key}`;
  }

  try {
    const logger = createDiscordDbLogger({ discord: fakeDiscord });

    // 1. #authorized-users
    logger.logAuthorizedUser({
      discordUserId: '123456789',
      username: 'ExampleUser',
      displayName: 'Example Display',
      avatarHash: 'abc123',
      bannerHash: 'a_ban456',
      authorizedAt: '2026-12-08T00:00:00.000Z',
      isReauthorization: false,
      scope: 'identify',
    });

    // 2. #user-profiles
    logger.logUserProfile({
      discordUserId: '123456789',
      username: 'ExampleUser',
      displayName: 'Example Display',
      avatarHash: 'abc123',
      bannerHash: null,
      updatedAt: '2026-12-08T00:00:00.000Z',
      changedFields: ['avatar'],
    });

    // 3. #authorization-logs
    logger.logAuthorizationEvent({
      eventType: 'First authorization',
      discordUserId: '123456789',
      username: 'ExampleUser',
      scope: 'identify',
      details: 'Authorization success',
    });

    // 4. #access-logs
    logger.logAccessEvent({
      action: 'Dashboard login',
      adminId: 'Owner-1a2b3c',
      details: 'Authenticated into dashboard',
      ip: '127.0.0.1',
      success: true,
    });

    // 5. #unauthorized-logs
    logger.logUnauthorizedAttempt({
      discordUserId: null,
      reason: 'User cancelled',
      errorDescription: 'The resource owner denied the request',
    });

    // 6. #returning-users-logs
    logger.logReturningUser({
      discordUserId: '123456789',
      username: 'ExampleUser',
      visitorId: 'vid123456',
      firstVisitAt: '2026-12-01T00:00:00.000Z',
      latestVisitAt: '2026-12-08T00:00:00.000Z',
      firstAuthorizedAt: '2026-12-01T00:05:00.000Z',
      latestAuthorizedAt: '2026-12-08T00:00:00.000Z',
      totalVisits: 4,
      totalAuthorizations: 2,
      triggerReason: 'Returning website visitor',
    });

    // 7. #profile-access-logs
    logger.logProfileAccessReport({
      discordUserId: '123456789',
      username: 'ExampleUser',
      usernameRetrieved: true,
      avatarRetrieved: true,
      bannerRetrieved: false,
      scope: 'identify',
      timestamp: '2026-12-08T00:00:00.000Z',
    });

    // Allow microtasks from fire-and-forget dispatch to settle
    await new Promise((r) => setTimeout(r, 30));

    assert.strictEqual(sent.length, 7, `Expected 7 channel logs, got ${sent.length}`);
    const ids = sent.map((s) => s.id);
    assert.deepStrictEqual(ids, [
      'test-authorizedUsers',
      'test-userProfiles',
      'test-authorizationLogs',
      'test-accessLogs',
      'test-unauthorizedLogs',
      'test-returningUsersLogs',
      'test-profileAccessLogs',
    ]);

    const profileReportDesc = sent[6].payload.embeds[0].data.description;
    assert(profileReportDesc.includes('PROFILE ACCESS REPORT'), 'Missing report header');
    assert(profileReportDesc.includes('- Username: Retrieved'), 'Missing username retrieved line');
    assert(profileReportDesc.includes('- Avatar: Retrieved'), 'Missing avatar retrieved line');
    assert(profileReportDesc.includes('- Banner: Not available'), 'Missing banner not available line');
    assert(profileReportDesc.includes('Scope: identify'), 'Missing scope line');

    // Each category's embed carries its expected title
    const titles = sent.map((s) => s.payload.embeds[0].data.title || '');
    assert.match(titles[0], /Authorized User/, 'authorized users title');
    assert.match(titles[1], /User Profile Record/, 'user profile title');
    assert.match(titles[2], /Authorization Event/, 'authorization log title');
    assert.match(titles[3], /Admin Access Log/, 'access log title');
    assert.match(titles[4], /Unauthorized/, 'unauthorized title');
    assert.match(titles[5], /Returning User/, 'returning user title');
    assert.match(titles[6], /PROFILE ACCESS REPORT/, 'profile access title');

    // Long, user-controlled input must not throw and must respect Discord limits
    const sentBefore = sent.length;
    const longReason = 'r'.repeat(600);
    const longDesc = 'd'.repeat(3000);
    assert.doesNotThrow(() => logger.logUnauthorizedAttempt({ discordUserId: null, reason: longReason, errorDescription: longDesc }));
    assert.doesNotThrow(() => logger.logUserProfile({ discordUserId: '1', username: 'u', changedFields: Array(300).fill('avatar') }));
    await new Promise((r) => setTimeout(r, 30));
    assert.equal(sent.length, sentBefore + 2, 'long inputs must still be delivered');
    for (const entry of sent) {
      const data = entry.payload.embeds[0].data;
      assert.ok((data.title || '').length <= 256, `title too long: ${(data.title || '').length}`);
      for (const f of data.fields || []) {
        assert.ok(f.value.length <= 1024, `field ${f.name} value too long: ${f.value.length}`);
      }
    }

    // A missing channel is skipped with a warning and must not throw into the caller
    const savedChannel = process.env.ACCESS_LOGS_CHANNEL_ID;
    delete process.env.ACCESS_LOGS_CHANNEL_ID;
    const before2 = sent.length;
    assert.doesNotThrow(() => logger.logAccessEvent({ action: 'x', success: true, timestamp: '2026-12-08T00:00:00.000Z' }));
    await new Promise((r) => setTimeout(r, 30));
    assert.equal(sent.length, before2, 'no channel configured means nothing is sent');
    process.env.ACCESS_LOGS_CHANNEL_ID = savedChannel;

    // Access logs record admin actions with the acting admin's ID
    const beforeAccess = sent.length;
    logger.logAccessEvent({ action: 'Payment confirmed', adminId: '555', target: 'order_abc', details: 'ok', success: true, timestamp: '2026-12-08T00:00:00.000Z' });
    await new Promise((r) => setTimeout(r, 30));
    assert.equal(sent.length, beforeAccess + 1);
    const accessEmbed = sent[sent.length - 1].payload.embeds[0].data;
    assert.match(accessEmbed.title, /Payment confirmed/);
    assert.ok(accessEmbed.fields.some((f) => f.name === 'Admin ID' && f.value.includes('555')), 'admin ID recorded');

    console.log('All 7 Discord database channel logger assertions passed.');
  } finally {
    for (const [envName, val] of Object.entries(originalEnv)) {
      if (val === undefined) delete process.env[envName];
      else process.env[envName] = val;
    }
  }
}

run().catch((err) => {
  console.error(err);
  process.exit(1);
});
