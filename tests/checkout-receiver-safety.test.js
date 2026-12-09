const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const TEMP_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'chai-checkout-test-'));
const TEMP_UPLOAD_DIR = path.join(TEMP_DATA_DIR, 'uploads');

// Configure BEFORE requiring server.js. The gateway points at a closed local port so
// the receiving-account sync fails deterministically (connection refused).
process.env.CHAI_DATA_DIR = TEMP_DATA_DIR;
process.env.CHAI_UPLOAD_DIR = TEMP_UPLOAD_DIR;
process.env.SKIP_DISCORD_LOGIN = 'true';
process.env.DISCORD_REQUIRE_GUILD_MEMBER = 'false';
process.env.YOUPI_API_URL = 'http://127.0.0.1:9';
process.env.YOUPI_ADMIN_TOKEN = 'test-admin-token';
process.env.YOUPI_MERCHANT_ID = 'merchant_test';
process.env.YOUPI_WEBHOOK_SECRET = 'test-youpi-webhook-secret-checkout';
process.env.UPI_ID = 'chai.lounge1234@ybl';

const srv = require('../server');
const { checkPayeeMatch } = require('../lib/paymentProofVerifier');

let httpServer;
let baseUrl;

async function reqJson(urlPath, opts = {}) {
  const res = await fetch(`${baseUrl}${urlPath}`, { redirect: 'manual', ...opts });
  const text = await res.text();
  let json = null;
  try { json = JSON.parse(text); } catch {}
  return { status: res.status, json };
}

describe('Checkout refuses to open a payment session without a confirmed receiving account', () => {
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
    if (httpServer) {
      if (typeof httpServer.closeAllConnections === 'function') httpServer.closeAllConnections();
      await new Promise((resolve) => httpServer.close(resolve));
    }
    fs.rmSync(TEMP_DATA_DIR, { recursive: true, force: true });
    await new Promise((resolve) => setTimeout(resolve, 20));
  });

  it('returns 503 and creates no order when the gateway sync fails', async () => {
    const users = srv.loadUsers();
    users['u_sync'] = { discordUserId: 'u_sync', username: 'syncer', displayName: 'Syncer', avatar: null };
    srv.saveUsers(users);
    const token = srv.createSession({ role: 'user', discordUserId: 'u_sync' });
    const res = await reqJson('/api/youpi/create-session', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body: JSON.stringify({ itemId: 'vip_voice_access' }),
    });
    assert.equal(res.status, 503);
    assert.match(res.json.error, /temporarily unavailable/);
    const youpiOrders = Object.values(srv.loadOrders()).filter((o) => o.discordUserId === 'u_sync' && o.type === 'youpi');
    assert.equal(youpiOrders.length, 0, 'no payment order may be created when the receiver is unconfirmed');
  });
});

describe('OCR receiver fallback only counts a masked suffix inside the receiver field', () => {
  const configured = 'chai.lounge1234@ybl';

  it('does not match when the suffix is in a note or sender field and a receiver label is elsewhere', () => {
    const passResults = [{
      text: 'Note: xxxx1234@ybl was used before\nPaid to Bob\nAmount ₹149\nFrom: 9876543210@okaxis',
    }];
    const res = checkPayeeMatch(passResults, configured);
    assert.notEqual(res.status, 'matched');
    assert.equal(res.matched, false);
  });

  it('treats a masked suffix in the receiver value as inconclusive and requires manual verification', () => {
    const passResults = [{ text: 'Paid to Chai Lounge\nxxxx1234@ybl\nFrom: 9876543210@okaxis' }];
    const res = checkPayeeMatch(passResults, configured);
    assert.equal(res.status, 'inconclusive');
    assert.equal(res.matched, false);
  });

  it('treats a different UPI ID sharing the last 4 digits as inconclusive rather than matched', () => {
    const passResults = [{ text: 'Paid to\nother.user1234@ybl\nFrom: 9876543210@okaxis' }];
    const res = checkPayeeMatch(passResults, configured);
    assert.equal(res.status, 'inconclusive');
    assert.equal(res.matched, false);
  });

  it('matches only when the full configured UPI ID matches', () => {
    const passResults = [{ text: 'Paid to\nchai.lounge1234@ybl\nFrom: 9876543210@okaxis' }];
    const res = checkPayeeMatch(passResults, configured);
    assert.equal(res.status, 'matched');
    assert.equal(res.matched, true);
  });
});
