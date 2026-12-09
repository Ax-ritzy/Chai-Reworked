const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const TEMP_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'chai-race-outbox-'));
process.env.CHAI_DATA_DIR = TEMP_DATA_DIR;
process.env.CHAI_UPLOAD_DIR = path.join(TEMP_DATA_DIR, 'uploads');
process.env.SKIP_DISCORD_LOGIN = 'true';
process.env.DISCORD_REQUIRE_GUILD_MEMBER = 'false';
process.env.DISCORD_COMMUNITY_GUILD_ID = 'guild-1';
process.env.DISCORD_ROLE_VIP_VOICE = 'role-vip-1';

const djs = require('discord.js');
const srv = require('../server');
const { createDiscordDbLogger, CHANNEL_ENV_MAP } = require('../lib/discordDbLogger');

const wait = (ms) => new Promise((r) => setTimeout(r, ms));

// ---- Fake Discord guild: role changes live in `held`. A test can hold a removal open. ----
const held = new Set();
let onRemoveStart = null;
let removeGate = null;
const fakeGuild = {
  id: 'guild-1',
  members: {
    async fetch(userId) {
      return {
        id: userId,
        roles: {
          async add(roleId) {
            await wait(2);
            held.add(`${userId}:${roleId}`);
          },
          async remove(roleId) {
            held.delete(`${userId}:${roleId}`);
            if (onRemoveStart) onRemoveStart();
            if (removeGate) await removeGate;
          },
        },
      };
    },
  },
};
djs.Client.prototype.isReady = () => true;
djs.GuildManager.prototype.fetch = async () => fakeGuild;

describe('confirmation and revocation of one order', () => {
  before(() => srv.setStoragePaths({ dataDir: TEMP_DATA_DIR, uploadDir: process.env.CHAI_UPLOAD_DIR }));

  it('a confirmation that arrives mid-revocation cannot leave a revoked order holding the role', async () => {
    const orderId = 'order_race_01';
    const userId = 'u_race';
    const roleKey = `${userId}:role-vip-1`;
    // Status fulfilled with a failed grant, so a confirm retry is allowed to re-grant.
    const order = {
      orderId,
      discordUserId: userId,
      itemId: 'vip_voice_access',
      itemName: 'VIP Voice Access',
      amount: 14900,
      status: 'fulfilled',
      roleGrantError: 'earlier failure',
    };
    await srv.updateOrders((o) => { o[orderId] = order; });
    held.add(roleKey);

    const removeStarted = new Promise((r) => { onRemoveStart = r; });
    let releaseGate;
    removeGate = new Promise((r) => { releaseGate = r; });

    const revoke = srv.revokeOrderPerks(orderId, { revokedBy: 'admin1' });
    await removeStarted;   // revocation has removed the role and is paused
    onRemoveStart = null;

    const confirm = srv.fulfillOrderPerks(order, { confirmedBy: 'admin2' });
    await wait(50);        // if confirm could run now, it would grant the role here
    releaseGate();
    const [revokeResult, confirmResult] = await Promise.all([revoke, confirm]);
    removeGate = null;

    assert.equal(revokeResult.outcome, 'revoked');
    assert.equal(confirmResult.roleGrantError, 'order_revoked', 'confirm must see the revocation');
    assert.equal(srv.loadOrders()[orderId].status, 'revoked');
    assert.equal(held.has(roleKey), false, 'a revoked order must not hold the role');
  });

  it('two simultaneous revokes: exactly one removes the role, the other is a no-op', async () => {
    const orderId = 'order_double_revoke';
    const userId = 'u_double';
    await srv.updateOrders((o) => {
      o[orderId] = { orderId, discordUserId: userId, itemId: 'vip_voice_access', itemName: 'VIP', amount: 14900, status: 'fulfilled' };
    });
    held.add(`${userId}:role-vip-1`);

    const [a, b] = await Promise.all([
      srv.revokeOrderPerks(orderId, { revokedBy: 'admin1' }),
      srv.revokeOrderPerks(orderId, { revokedBy: 'admin2' }),
    ]);
    const outcomes = [a.outcome, b.outcome].sort();
    assert.deepEqual(outcomes, ['already_revoked', 'revoked']);
    const stored = srv.loadOrders()[orderId];
    assert.equal(stored.status, 'revoked');
    assert.equal(stored.revokedBy, a.outcome === 'revoked' ? 'admin1' : 'admin2', 'revokedBy is written once');
  });
});

describe('audit outbox', () => {
  const outboxOpts = { baseDelayMs: 1, flushIntervalMs: 60_000 };
  let savedChannel;
  const outboxFiles = [];

  before(() => {
    savedChannel = process.env[CHANNEL_ENV_MAP.accessLogs];
    process.env[CHANNEL_ENV_MAP.accessLogs] = 'chan-access';
  });
  after(() => {
    if (savedChannel === undefined) delete process.env[CHANNEL_ENV_MAP.accessLogs];
    else process.env[CHANNEL_ENV_MAP.accessLogs] = savedChannel;
  });

  function fakeDiscord(state) {
    return {
      isReady: () => state.ready,
      channels: {
        cache: new Map(),
        async fetch(id) {
          return {
            id,
            async send(payload) {
              if (state.sendError) throw state.sendError();
              state.sent.push(payload);
            },
          };
        },
      },
    };
  }
  const logEvent = (logger, action = 'Payment confirmed') =>
    logger.logAccessEvent({ action, adminId: '555', success: true, timestamp: new Date().toISOString() });
  const outboxFile = (name) => {
    const f = path.join(TEMP_DATA_DIR, `${name}.json`);
    outboxFiles.push(f);
    return f;
  };

  it('events logged while the bot is offline survive a restart and are delivered exactly once', async () => {
    const file = outboxFile('outbox-restart');
    const offline = { ready: false, sent: [] };
    const first = createDiscordDbLogger({ discord: fakeDiscord(offline), outboxFile: file, outboxOptions: outboxOpts });
    logEvent(first);
    logEvent(first);
    await wait(10);
    assert.deepEqual(first.getOutboxStats(), { pending: 2, dead: 0 }, 'nothing dropped while offline');
    assert.equal(JSON.parse(fs.readFileSync(file, 'utf8')).entries.length, 2, 'events are on disk');
    first.stopOutbox();

    // Simulated restart: a new logger reads the same file once the bot is back.
    const online = { ready: true, sent: [] };
    const second = createDiscordDbLogger({ discord: fakeDiscord(online), outboxFile: file, outboxOptions: outboxOpts });
    await second.flushOutbox();
    assert.equal(online.sent.length, 2, 'both backlogged events delivered');
    assert.deepEqual(second.getOutboxStats(), { pending: 0, dead: 0 });
    assert.equal(JSON.parse(fs.readFileSync(file, 'utf8')).entries.length, 0, 'delivered events are removed');
    second.stopOutbox();
  });

  it('a failing send is retried with backoff, then dead-lettered; retryDeadLetters requeues it', async () => {
    const file = outboxFile('outbox-retry');
    const state = {
      ready: true,
      sent: [],
      sendError: () => new Error('socket hang up'),
    };
    const logger = createDiscordDbLogger({
      discord: fakeDiscord(state),
      outboxFile: file,
      outboxOptions: { ...outboxOpts, maxAttempts: 3 },
    });
    logEvent(logger);
    for (let i = 0; i < 20 && logger.getOutboxStats().dead === 0; i += 1) {
      await wait(3);
      await logger.flushOutbox();
    }
    assert.deepEqual(logger.getOutboxStats(), { pending: 0, dead: 1 });
    const [dead] = logger.getDeadLetters();
    assert.equal(dead.attempts, 3);
    assert.match(dead.lastError, /socket hang up/);

    state.sendError = null;
    assert.equal(logger.retryDeadLetters(), 1);
    await logger.flushOutbox();
    assert.equal(state.sent.length, 1, 'requeued event is delivered');
    assert.deepEqual(logger.getOutboxStats(), { pending: 0, dead: 0 });
    logger.stopOutbox();
  });

  it('a permanent Discord rejection is dead-lettered immediately, not retried', async () => {
    const file = outboxFile('outbox-permanent');
    const state = {
      ready: true,
      sent: [],
      sendError: () => Object.assign(new Error('Invalid Form Body'), { code: 50035 }),
    };
    const logger = createDiscordDbLogger({ discord: fakeDiscord(state), outboxFile: file, outboxOptions: outboxOpts });
    logEvent(logger);
    await wait(10);
    assert.deepEqual(logger.getOutboxStats(), { pending: 0, dead: 1 });
    assert.equal(logger.getDeadLetters()[0].attempts, 1, 'a permanent error uses exactly one attempt');
    logger.stopOutbox();
  });

  after(() => {
    for (const f of outboxFiles) { try { fs.rmSync(f, { force: true }); } catch {} }
  });
});
