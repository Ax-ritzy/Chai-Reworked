const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

// ---- Transactional in-memory PostgreSQL Pool simulator ----
// Models PostgreSQL READ COMMITTED row locks for chai_kv_store so we can test:
// 1) Concurrent first-insert race (INSERT ... ON CONFLICT DO NOTHING + SELECT ... FOR UPDATE)
// 2) End-to-end server.js loadOrders/saveOrders/loadUsers/saveUsers with PG enabled
function createFakePgModule() {
  const committed = new Map(); // store_key -> json string
  const rowLocks = new Map();  // store_key -> Promise queue tail

  function acquireLock(key) {
    const prev = rowLocks.get(key) || Promise.resolve();
    let release;
    const gate = new Promise((resolve) => { release = resolve; });
    const tail = prev.then(() => gate, () => gate);
    rowLocks.set(key, tail);
    return prev.then(() => () => {
      release();
      if (rowLocks.get(key) === tail) rowLocks.delete(key);
    });
  }

  class FakeClient {
    constructor() {
      this.inTx = false;
      this.heldLocks = new Map(); // key -> release fn
      this.txWrites = new Map();  // key -> json string (or null)
    }

    async _lockKey(key) {
      if (!this.heldLocks.has(key)) {
        const release = await acquireLock(key);
        this.heldLocks.set(key, release);
      }
    }

    _releaseAllLocks() {
      for (const release of this.heldLocks.values()) release();
      this.heldLocks.clear();
    }

    async query(sql, params = []) {
      const q = String(sql).trim();
      if (/^CREATE TABLE/i.test(q)) {
        return { rows: [] };
      }
      if (/^BEGIN$/i.test(q)) {
        this.inTx = true;
        this.txWrites.clear();
        return { rows: [] };
      }
      if (/^COMMIT$/i.test(q)) {
        for (const [k, v] of this.txWrites.entries()) {
          committed.set(k, v);
        }
        this.txWrites.clear();
        this.inTx = false;
        this._releaseAllLocks();
        return { rows: [] };
      }
      if (/^ROLLBACK$/i.test(q)) {
        this.txWrites.clear();
        this.inTx = false;
        this._releaseAllLocks();
        return { rows: [] };
      }
      if (/^INSERT INTO chai_kv_store[\s\S]*ON CONFLICT \(store_key\) DO NOTHING/i.test(q)) {
        const [key, jsonStr] = params;
        if (this.inTx) {
          await this._lockKey(key);
          if (!this.txWrites.has(key) && !committed.has(key)) {
            this.txWrites.set(key, jsonStr);
          }
        } else if (!committed.has(key)) {
          committed.set(key, jsonStr);
        }
        return { rows: [] };
      }
      if (/^INSERT INTO chai_kv_store[\s\S]*ON CONFLICT \(store_key\) DO UPDATE/i.test(q)) {
        const [key, jsonStr] = params;
        if (this.inTx) {
          await this._lockKey(key);
          this.txWrites.set(key, jsonStr);
        } else {
          committed.set(key, jsonStr);
        }
        return { rows: [] };
      }
      if (/^UPDATE chai_kv_store SET data = \$2::jsonb/i.test(q)) {
        const [key, jsonStr] = params;
        if (this.inTx) {
          await this._lockKey(key);
          if (this.txWrites.has(key) || committed.has(key)) {
            this.txWrites.set(key, jsonStr);
          }
        } else if (committed.has(key)) {
          committed.set(key, jsonStr);
        }
        return { rows: [] };
      }
      if (/^SELECT data FROM chai_kv_store WHERE store_key = \$1 FOR UPDATE/i.test(q)) {
        const [key] = params;
        if (this.inTx) {
          await this._lockKey(key);
          const raw = this.txWrites.has(key) ? this.txWrites.get(key) : committed.get(key);
          return { rows: raw !== undefined ? [{ data: JSON.parse(raw) }] : [] };
        }
        const raw = committed.get(key);
        return { rows: raw !== undefined ? [{ data: JSON.parse(raw) }] : [] };
      }
      if (/^SELECT data FROM chai_kv_store WHERE store_key = \$1$/i.test(q)) {
        const [key] = params;
        const raw = committed.get(key);
        return { rows: raw !== undefined ? [{ data: JSON.parse(raw) }] : [] };
      }
      throw new Error(`Unexpected SQL in FakePgClient: ${q}`);
    }

    release() {
      if (this.inTx) {
        this.txWrites.clear();
        this.inTx = false;
        this._releaseAllLocks();
      }
    }
  }

  class FakePool {
    on() {}
    async query(sql, params) {
      const c = new FakeClient();
      try { return await c.query(sql, params); } finally { c.release(); }
    }
    async connect() {
      return new FakeClient();
    }
    async end() {}
  }

  return {
    Pool: FakePool,
    __reset: () => {
      committed.clear();
      rowLocks.clear();
    },
    __peek: (key) => (committed.has(key) ? JSON.parse(committed.get(key)) : null),
  };
}

// Install fake 'pg' before loading pgStore / server
const pgPath = require.resolve('pg');
const fakePg = createFakePgModule();
require.cache[pgPath] = {
  id: pgPath,
  filename: pgPath,
  loaded: true,
  exports: fakePg,
};

const TEMP_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'chai-pg-outbox-'));
const TEMP_UPLOAD_DIR = path.join(TEMP_DATA_DIR, 'uploads');

process.env.CHAI_DATA_DIR = TEMP_DATA_DIR;
process.env.CHAI_UPLOAD_DIR = TEMP_UPLOAD_DIR;
process.env.DATABASE_URL = 'postgres://fake:fake@127.0.0.1:5432/chai_test';
process.env.SKIP_DISCORD_LOGIN = 'true';
process.env.DISCORD_REQUIRE_GUILD_MEMBER = 'false';

const pgStore = require('../lib/pgStore');
const srv = require('../server');
const { createAuditOutbox, DeferredDelivery } = require('../lib/auditOutbox');

const wait = (ms) => new Promise((r) => setTimeout(r, ms));

describe('PostgreSQL store concurrency and server read/write consistency', () => {
  let httpServer;
  let baseUrl;

  before(async () => {
    fakePg.__reset();
    srv.setStoragePaths({ dataDir: TEMP_DATA_DIR, uploadDir: TEMP_UPLOAD_DIR });
    httpServer = srv.startServer({ port: 0, skipDiscordLogin: true });
    await new Promise((resolve) => {
      if (httpServer.listening) return resolve();
      httpServer.once('listening', resolve);
    });
    baseUrl = `http://127.0.0.1:${httpServer.address().port}`;
  });

  after(async () => {
    if (httpServer) await new Promise((resolve) => httpServer.close(resolve));
    await pgStore.closePgStore();
    fs.rmSync(TEMP_DATA_DIR, { recursive: true, force: true });
  });

  it('updateStore serializes concurrent first-time inserts on a missing key without losing writes', async () => {
    fakePg.__reset();
    assert.equal(fakePg.__peek('orders'), null);

    await Promise.all([
      pgStore.updateStore('orders', {}, async (orders) => {
        await wait(15);
        orders.order_first_a = { orderId: 'order_first_a', amount: 4900 };
      }),
      pgStore.updateStore('orders', {}, async (orders) => {
        await wait(5);
        orders.order_first_b = { orderId: 'order_first_b', amount: 9900 };
      }),
    ]);

    const stored = await pgStore.readStore('orders', {});
    assert.equal(stored.order_first_a?.amount, 4900, 'first concurrent insert must not be overwritten');
    assert.equal(stored.order_first_b?.amount, 9900, 'second concurrent insert must not be overwritten');
  });

  it('updateStore recovers cleanly when the first concurrent first-time writer rolls back', async () => {
    fakePg.__reset();

    const p1 = pgStore.updateStore('orders', {}, async (orders) => {
      orders.bad_order = { orderId: 'bad_order' };
      await wait(10);
      throw new Error('simulated mutator failure');
    });
    const p2 = pgStore.updateStore('orders', {}, async (orders) => {
      orders.good_order = { orderId: 'good_order', amount: 2900 };
    });

    await assert.rejects(p1, /simulated mutator failure/);
    await p2;

    const stored = await pgStore.readStore('orders', {});
    assert.equal(stored.bad_order, undefined);
    assert.equal(stored.good_order?.amount, 2900);
  });

  it('server loadOrders/saveOrders and loadUsers/saveUsers read and write PostgreSQL instead of stale JSON files', async () => {
    fakePg.__reset();

    // Put conflicting stale data into local JSON files to prove PG is used instead
    fs.writeFileSync(path.join(TEMP_DATA_DIR, 'users.json'), JSON.stringify({
      u_pg_1: { discordUserId: 'u_pg_1', username: 'stale_json', displayName: 'Stale JSON' },
    }));
    fs.writeFileSync(path.join(TEMP_DATA_DIR, 'orders.json'), JSON.stringify({}));

    await srv.saveUsers({
      u_pg_1: { discordUserId: 'u_pg_1', username: 'pg_user', displayName: 'PG User', avatar: null },
    });
    const loadedUsers = await srv.loadUsers();
    assert.equal(loadedUsers.u_pg_1.displayName, 'PG User');
    assert.equal(fakePg.__peek('users').u_pg_1.displayName, 'PG User');

    const token = srv.createSession({ role: 'user', discordUserId: 'u_pg_1' });

    const meRes = await fetch(`${baseUrl}/api/auth/me`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    assert.equal(meRes.status, 200);
    const meJson = await meRes.json();
    assert.equal(meJson.user.displayName, 'PG User');

    const createRes = await fetch(`${baseUrl}/api/create-order`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body: JSON.stringify({ itemId: 'vip_voice_access' }),
    });
    assert.equal(createRes.status, 200);
    const { orderId } = await createRes.json();

    // Local orders.json is still empty, but loadOrders and /api/order-status read PG!
    assert.deepEqual(JSON.parse(fs.readFileSync(path.join(TEMP_DATA_DIR, 'orders.json'), 'utf8')), {});
    const pgOrders = await srv.loadOrders();
    assert.equal(pgOrders[orderId].status, 'awaiting_payment');

    const statusRes = await fetch(`${baseUrl}/api/order-status/${orderId}`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    assert.equal(statusRes.status, 200);
    const statusJson = await statusRes.json();
    assert.equal(statusJson.status, 'awaiting_payment');
    assert.equal(statusJson.itemName, 'VIP Voice Access');

    // Direct saveOrders round-trips through PG too
    pgOrders[orderId].status = 'fulfilled';
    await srv.saveOrders(pgOrders);
    const afterSave = await srv.loadOrders();
    assert.equal(afterSave[orderId].status, 'fulfilled');
  });
});

describe('Audit outbox persistence failure recovery', () => {
  it('spills to recovery file on primary write failure, survives restart, and reconciles when primary recovers', async () => {
    const sandbox = fs.mkdtempSync(path.join(os.tmpdir(), 'chai-outbox-recover-'));
    try {
      const blocker = path.join(sandbox, 'blocked-dir');
      fs.writeFileSync(blocker, 'not a directory');
      const primaryFile = path.join(blocker, 'audit-outbox.json');
      const spillFile = path.join(sandbox, 'audit-outbox.recovery.json');

      const persistErrors = [];
      let online = false;
      const delivered = [];
      const silentLog = { error: () => {}, warn: () => {}, log: () => {} };

      const first = createAuditOutbox({
        file: primaryFile,
        fallbackFile: spillFile,
        persistRetryMs: 30,
        flushIntervalMs: 60_000,
        log: silentLog,
        onPersistError: (err) => persistErrors.push(err.message),
        deliver: async (_entry, payload) => {
          if (!online) throw new DeferredDelivery('bot offline');
          delivered.push(payload);
        },
      });

      const id = first.enqueue({ channelKey: 'accessLogs', payload: { msg: 'audit-1' } });
      await wait(25);

      assert.ok(id);
      assert.equal(first.persistStatus().dirty, true, 'must record dirty state when primary write fails');
      assert.ok(first.persistStatus().lastError, 'must record persistence error');
      assert.ok(persistErrors.length >= 1, 'must invoke onPersistError callback');
      assert.ok(fs.existsSync(spillFile), 'must spill event to recovery file');
      first.stop();

      // Simulate restart while primary path is still broken: recovery file restores the event
      const second = createAuditOutbox({
        file: primaryFile,
        fallbackFile: spillFile,
        persistRetryMs: 30,
        flushIntervalMs: 60_000,
        log: silentLog,
        deliver: async (_entry, payload) => {
          if (!online) throw new DeferredDelivery('bot offline');
          delivered.push(payload);
        },
      });
      assert.deepEqual(second.stats(), { pending: 1, dead: 0 }, 'recovered pending event from spill file');
      assert.equal(second.persistStatus().dirty, true);

      // Primary storage recovers (blocker file removed so directory can be created)
      fs.rmSync(blocker, { force: true });
      await wait(60);

      assert.equal(second.persistStatus().dirty, false, 'auto-retry must persist queue to primary file');
      assert.equal(second.persistStatus().lastError, null);
      assert.ok(fs.existsSync(primaryFile), 'primary outbox file must now exist on disk');
      assert.equal(JSON.parse(fs.readFileSync(primaryFile, 'utf8')).entries.length, 1);
      assert.equal(fs.existsSync(spillFile), false, 'spill file must be cleaned up once primary persists');

      // Discord comes back online and delivers the recovered event once
      online = true;
      await second.flush({ force: true });
      assert.equal(delivered.length, 1);
      assert.deepEqual(delivered[0], { msg: 'audit-1' });
      assert.deepEqual(second.stats(), { pending: 0, dead: 0 });
      assert.equal(JSON.parse(fs.readFileSync(primaryFile, 'utf8')).entries.length, 0);
      second.stop();
    } finally {
      fs.rmSync(sandbox, { recursive: true, force: true });
    }
  });

  it('falls back to OS temp spill when both primary and custom fallbackFile fail, and reports allPersistenceFailed when all targets fail', async () => {
    const sandbox = fs.mkdtempSync(path.join(os.tmpdir(), 'chai-outbox-both-fail-'));
    try {
      const blocker1 = path.join(sandbox, 'blocked-primary');
      const blocker2 = path.join(sandbox, 'blocked-fallback');
      fs.writeFileSync(blocker1, 'not a directory');
      fs.writeFileSync(blocker2, 'not a directory');
      const primaryFile = path.join(blocker1, 'audit-outbox.json');
      const badFallback = path.join(blocker2, 'audit-outbox.recovery.json');

      const silentLog = { error: () => {}, warn: () => {}, log: () => {} };
      const persistInfos = [];

      // Case 1: primary and custom fallbackFile both fail -> OS temp spill saves the event
      const first = createAuditOutbox({
        file: primaryFile,
        fallbackFile: badFallback,
        persistRetryMs: 30,
        flushIntervalMs: 60_000,
        log: silentLog,
        onPersistError: (_err, info) => persistInfos.push(info),
        deliver: async () => { throw new DeferredDelivery('bot offline'); },
      });
      first.enqueue({ channelKey: 'accessLogs', payload: { msg: 'audit-temp-spill' } });
      await wait(20);

      assert.equal(first.persistStatus().dirty, true);
      assert.equal(first.persistStatus().allPersistenceFailed, false, 'OS temp spill succeeded');
      assert.equal(persistInfos[0].allPersistenceFailed, false);
      first.stop();

      // Restart with same broken primary & fallbackFile: event is recovered from OS temp spill
      const delivered = [];
      const second = createAuditOutbox({
        file: primaryFile,
        fallbackFile: badFallback,
        persistRetryMs: 30,
        flushIntervalMs: 60_000,
        log: silentLog,
        deliver: async (_entry, payload) => { delivered.push(payload); },
      });
      assert.deepEqual(second.stats(), { pending: 1, dead: 0 });
      await second.flush({ force: true });
      assert.deepEqual(delivered, [{ msg: 'audit-temp-spill' }]);
      second.stop();

      // Case 2: primary and recovery file both fail, but PostgreSQL is enabled -> survives restart via PG
      let pgOnline = false;
      const pgDelivered = [];
      const pgOutbox1 = createAuditOutbox({
        file: primaryFile,
        fallbackFile: null, // simulates recovery file also unavailable
        pgKey: 'audit_outbox:double_fail_test',
        persistRetryMs: 60_000,
        flushIntervalMs: 60_000,
        log: silentLog,
        deliver: async (_entry, payload) => {
          if (!pgOnline) throw new DeferredDelivery('bot offline');
          pgDelivered.push(payload);
        },
      });
      pgOutbox1.enqueue({ channelKey: 'accessLogs', payload: { msg: 'audit-pg-fallback' } });
      await pgOutbox1.stop();

      assert.equal(pgOutbox1.persistStatus().pgPersisted, true, 'must persist to PostgreSQL when both primary and recovery files fail');
      assert.equal(pgOutbox1.persistStatus().durablyQueued, true, 'event is durably queued once PG write succeeds');
      assert.equal(pgOutbox1.persistStatus().unpersistedCount, 0);
      assert.equal(pgOutbox1.persistStatus().allPersistenceFailed, false);

      // Restart with broken primary and no recovery file: event is recovered from PostgreSQL and delivered
      const pgOutbox2 = createAuditOutbox({
        file: primaryFile,
        fallbackFile: null,
        pgKey: 'audit_outbox:double_fail_test',
        persistRetryMs: 60_000,
        flushIntervalMs: 60_000,
        log: silentLog,
        deliver: async (_entry, payload) => {
          if (!pgOnline) throw new DeferredDelivery('bot offline');
          pgDelivered.push(payload);
        },
      });
      await pgOutbox2.ready();
      assert.deepEqual(pgOutbox2.stats(), { pending: 1, dead: 0 }, 'recovered pending event from PostgreSQL');
      pgOnline = true;
      await pgOutbox2.flush({ force: true });
      assert.deepEqual(pgDelivered, [{ msg: 'audit-pg-fallback' }]);
      assert.deepEqual(pgOutbox2.stats(), { pending: 0, dead: 0 });
      await pgOutbox2.stop();

      // Case 3: primary fails, fallbackFile is null, and pgKey is null -> allPersistenceFailed is reported
      // and delivery does NOT happen until durable persistence succeeds
      const allFailInfos = [];
      const blockedDeliveries = [];
      const blocker3 = path.join(sandbox, 'blocked-case3');
      fs.writeFileSync(blocker3, 'not a directory');
      const recoverablePrimary = path.join(blocker3, 'audit-outbox.json');
      const third = createAuditOutbox({
        file: recoverablePrimary,
        fallbackFile: null,
        pgKey: null,
        persistRetryMs: 60_000,
        flushIntervalMs: 60_000,
        log: silentLog,
        onPersistError: (_err, info) => allFailInfos.push(info),
        deliver: async (_entry, payload) => { blockedDeliveries.push(payload); },
      });
      third.enqueue({ channelKey: 'accessLogs', payload: { msg: 'audit-no-disk' } });
      await wait(20);
      await third.flush({ force: true });

      assert.equal(blockedDeliveries.length, 0, 'must not attempt delivery before durable persistence succeeds');
      assert.equal(third.persistStatus().dirty, true);
      assert.equal(third.persistStatus().durablyQueued, false, 'must not treat event as durably queued when all persistence attempts fail');
      assert.equal(third.persistStatus().unpersistedCount, 1);
      assert.equal(third.persistStatus().allPersistenceFailed, true);
      assert.equal(allFailInfos[0].allPersistenceFailed, true);

      // Once storage recovers, flush() persists and delivers the retained event
      fs.rmSync(blocker3, { force: true });
      await third.flush({ force: true });
      assert.deepEqual(blockedDeliveries, [{ msg: 'audit-no-disk' }]);
      assert.equal(third.persistStatus().durablyQueued, true);
      assert.equal(third.persistStatus().allPersistenceFailed, false);
      third.stop();
    } finally {
      fs.rmSync(sandbox, { recursive: true, force: true });
    }
  });
});
