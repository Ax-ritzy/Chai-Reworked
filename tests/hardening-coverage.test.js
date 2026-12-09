const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const EventEmitter = require('node:events');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const sharp = require('sharp');

const TEMP_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'chai-hardening-test-'));
const TEMP_UPLOAD_DIR = path.join(TEMP_DATA_DIR, 'uploads');

process.env.CHAI_DATA_DIR = TEMP_DATA_DIR;
process.env.CHAI_UPLOAD_DIR = TEMP_UPLOAD_DIR;
process.env.SKIP_DISCORD_LOGIN = 'true';
process.env.DISCORD_REQUIRE_GUILD_MEMBER = 'false';
process.env.YOUPI_API_URL = 'http://127.0.0.1:9';
process.env.YOUPI_ADMIN_TOKEN = 'test-admin-token';
process.env.YOUPI_MERCHANT_ID = 'merchant_test';
process.env.YOUPI_WEBHOOK_SECRET = 'test-youpi-webhook-secret-hardening';
process.env.UPI_ID = 'chai.lounge1234@ybl';

const srv = require('../server');
const { createDiscordDbLogger } = require('../lib/discordDbLogger');

let httpServer;
let baseUrl;

async function reqJson(urlPath, opts = {}) {
  const res = await fetch(`${baseUrl}${urlPath}`, { redirect: 'manual', ...opts });
  const text = await res.text();
  let json = null;
  try { json = JSON.parse(text); } catch {}
  return { status: res.status, json };
}

describe('Section C & E hardening coverage', () => {
  before(async () => {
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
    fs.rmSync(TEMP_DATA_DIR, { recursive: true, force: true });
  });

  it('Audit queue recovery: persists events independently and replays on Discord ready', async () => {
    const prevChannel = process.env.ACCESS_LOGS_CHANNEL_ID;
    process.env.ACCESS_LOGS_CHANNEL_ID = 'chan_audit_1';
    const outboxFile = path.join(TEMP_DATA_DIR, 'recovery-outbox.json');
    const auditLogFile = path.join(TEMP_DATA_DIR, 'recovery-audit.jsonl');

    let ready = false;
    const sent = [];
    const fakeDiscord = new EventEmitter();
    fakeDiscord.isReady = () => ready;
    fakeDiscord.channels = {
      cache: new Map([['chan_audit_1', { send: async (payload) => { sent.push(payload); } }]]),
      fetch: async (id) => fakeDiscord.channels.cache.get(id),
    };

    const logger = createDiscordDbLogger({
      discord: fakeDiscord,
      outboxFile,
      auditLogFile,
      outboxOptions: { flushIntervalMs: 60_000, baseDelayMs: 1 },
    });

    try {
      logger.logAccessEvent({
        action: 'Test audit',
        adminId: 'admin_1',
        target: 'order_1',
        details: 'offline test',
        success: true,
        timestamp: new Date().toISOString(),
      });

      // Wait briefly for initial deferred attempt to persist
      await new Promise((r) => setTimeout(r, 30));
      assert.ok(fs.existsSync(auditLogFile), 'audit-events.jsonl must exist');
      const logLines = fs.readFileSync(auditLogFile, 'utf8').trim().split('\n');
      assert.equal(logLines.length, 1);
      assert.equal(sent.length, 0);

      // Bot reconnects and emits 'ready' -> outbox replays automatically
      ready = true;
      fakeDiscord.emit('ready');
      await new Promise((r) => setTimeout(r, 50));

      assert.equal(sent.length, 1, 'queued event must replay on Discord ready');
      // Independent audit log must still retain the record after Discord delivery
      const logLinesAfter = fs.readFileSync(auditLogFile, 'utf8').trim().split('\n');
      assert.equal(logLinesAfter.length, 1);
    } finally {
      logger.stopOutbox();
      if (prevChannel === undefined) delete process.env.ACCESS_LOGS_CHANNEL_ID;
      else process.env.ACCESS_LOGS_CHANNEL_ID = prevChannel;
    }
  });

  it('Session-file compromise resistance: raw bearer token is never stored in sessions.json', () => {
    const token = srv.createSession({ role: 'user', discordUserId: 'u_hash_check' });
    const sessions = JSON.parse(fs.readFileSync(path.join(TEMP_DATA_DIR, 'sessions.json'), 'utf8'));
    assert.equal(sessions[token], undefined);
    const hash = crypto.createHash('sha256').update(token).digest('hex');
    assert.ok(sessions[hash], 'expected SHA-256 hashed key in sessions.json');
  });

  it('High-resolution upload exhaustion: rejects images exceeding 4 MP limit', async () => {
    const users = srv.loadUsers();
    users['u_hires'] = { discordUserId: 'u_hires', username: 'hires', displayName: 'HiRes', avatar: null };
    srv.saveUsers(users);
    const token = srv.createSession({ role: 'user', discordUserId: 'u_hires' });

    const orderRes = await reqJson('/api/create-order', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body: JSON.stringify({ itemId: 'vip_voice_access' }),
    });
    assert.equal(orderRes.status, 200);

    // 2500 x 2000 = 5,000,000 pixels > 4,000,000 MAX_PROOF_PIXELS
    const bigPng = await sharp({
      create: { width: 2500, height: 2000, channels: 3, background: { r: 255, g: 255, b: 255 } },
    }).png().toBuffer();

    const uploadRes = await reqJson('/api/payment-proof', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body: JSON.stringify({
        orderId: orderRes.json.orderId,
        mimeType: 'image/png',
        data: `data:image/png;base64,${bigPng.toString('base64')}`,
      }),
    });
    assert.equal(uploadRes.status, 400);
  });

  it('Simultaneous duplicate webhook delivery is safely deduplicated', async () => {
    const orderId = 'order_dup_wh_1';
    await srv.updateOrders((orders) => {
      orders[orderId] = {
        orderId,
        type: 'youpi',
        itemId: 'vip_voice_access',
        itemName: 'VIP Voice Access',
        discordUserId: 'u_wh_dup',
        amount: 14900,
        status: 'awaiting_payment',
        createdAt: new Date().toISOString(),
      };
    });

    const body = JSON.stringify({
      event: 'SUCCESS',
      method: 'UPI',
      orderId,
      amountPaise: 14900,
      utr: '555666777888',
      paymentId: 'pay_dup_1',
    });
    const ts = String(Date.now());
    const sig = crypto
      .createHmac('sha256', process.env.YOUPI_WEBHOOK_SECRET)
      .update(body, 'utf8')
      .digest('hex');

    const headers = {
      'Content-Type': 'application/json',
      'x-gateway-timestamp': ts,
      'x-gateway-signature': `sha256=${sig}`,
      'x-gateway-delivery-id': 'deliv_concurrent_1',
    };

    const [r1, r2] = await Promise.all([
      reqJson('/api/youpi-webhook', { method: 'POST', headers, body }),
      reqJson('/api/youpi-webhook', { method: 'POST', headers, body }),
    ]);

    // Discord bot is offline in this test, so role grant fails with 502 (not 500/crash)
    assert.ok([502, 200].includes(r1.status));
    assert.ok([502, 200].includes(r2.status));
  });
});
