const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const sharp = require('sharp');

const TEMP_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'chai-safety-test-'));
const TEMP_UPLOAD_DIR = path.join(TEMP_DATA_DIR, 'uploads');

process.env.CHAI_DATA_DIR = TEMP_DATA_DIR;
process.env.CHAI_UPLOAD_DIR = TEMP_UPLOAD_DIR;
process.env.SKIP_DISCORD_LOGIN = 'true';
process.env.DISCORD_REQUIRE_GUILD_MEMBER = 'false';
process.env.UPI_ID = 'chailounge@upi';
if (!process.env.TESSDATA_DIR && fs.existsSync('/usr/share/tesseract-ocr/5/tessdata/eng.traineddata')) {
  process.env.TESSDATA_DIR = '/usr/share/tesseract-ocr/5/tessdata';
}

const srv = require('../server');
const { evaluateOcrPasses, verifyPaymentProof, terminateOcrWorker } = require('../lib/paymentProofVerifier');

let httpServer;
let baseUrl;

async function reqJson(urlPath, opts = {}) {
  const res = await fetch(`${baseUrl}${urlPath}`, { redirect: 'manual', ...opts });
  const text = await res.text();
  let json = null;
  try { json = JSON.parse(text); } catch {}
  return { status: res.status, json };
}

function receiptSvg({ amounts, utr = '123456789012', status = 'Paid', payee = 'chailounge@upi' }) {
  const amountLines = amounts
    .map((a, i) => `<text x="260" y="${120 + i * 50}" text-anchor="middle" font-family="Arial, sans-serif" font-size="40" font-weight="bold" fill="#000">${a}</text>`)
    .join('');
  const base = 60 + amounts.length * 50;
  return `
    <svg xmlns="http://www.w3.org/2000/svg" width="520" height="${base + 260}">
      <rect width="100%" height="100%" fill="#fff"/>
      <text x="260" y="40" text-anchor="middle" font-family="Arial, sans-serif" font-size="24" font-weight="bold" fill="#000">${status}</text>
      ${amountLines}
      <text x="40" y="${base + 80}" font-family="Arial, sans-serif" font-size="20" fill="#000">To: ${payee}</text>
      <text x="40" y="${base + 120}" font-family="Arial, sans-serif" font-size="20" fill="#000">UPI transaction ID: ${utr}</text>
      <text x="40" y="${base + 160}" font-family="Arial, sans-serif" font-size="20" fill="#000">Today 10:15 AM</text>
    </svg>`;
}

async function receiptPng(opts) {
  return sharp(Buffer.from(receiptSvg(opts))).png().toBuffer();
}

describe('Payment proof OCR is never proof on its own', () => {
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
    await terminateOcrWorker();
    fs.rmSync(TEMP_DATA_DIR, { recursive: true, force: true });
  });

  it('an OCR-matching receipt uploads to proof_submitted and never fulfills or grants a role', async () => {
    const users = srv.loadUsers();
    users['u_ocr'] = { discordUserId: 'u_ocr', username: 'ocr', displayName: 'Ocr', avatar: null };
    srv.saveUsers(users);
    const token = srv.createSession({ role: 'user', discordUserId: 'u_ocr' });

    const created = await reqJson('/api/create-order', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body: JSON.stringify({ itemId: 'pin_message' }),
    });
    assert.equal(created.status, 200);
    const { orderId } = created.json;
    const amountRupees = srv.SHOP_ITEMS.pin_message.amount / 100;

    const png = await receiptPng({ amounts: [`₹${amountRupees}`] });
    const res = await reqJson('/api/payment-proof', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body: JSON.stringify({ orderId, mimeType: 'image/png', data: png.toString('base64') }),
    });
    assert.equal(res.status, 200);
    assert.equal(res.json.status, 'proof_submitted', 'OCR match must leave the order awaiting manual confirmation');
    assert.equal(res.json.roleGranted, false);
    assert.equal(res.json.manualReviewRequired, true);

    const stored = srv.loadOrders()[orderId];
    assert.notEqual(stored.status, 'fulfilled');
    assert.equal(stored.confirmedBy, undefined, 'no automatic confirmer may be recorded');
  });
});

describe('OCR ambiguity is flagged for a human', () => {
  const order = { orderId: 'order_aaaa1111', amount: 14900 };
  const configuredUpiId = 'chailounge@upi';

  it('flags a screenshot with several different amounts instead of passing it', async () => {
    const buffer = await receiptPng({ amounts: ['₹149', '₹5,000'] });
    const res = await verifyPaymentProof({ buffer, order, configuredUpiId, existingOrders: {} });
    assert.equal(res.manualReviewRequired, true);
    assert.equal(res.ambiguous.multipleAmounts, true);
    assert.equal(res.verified, false);
  });

  it('flags multiple different transaction IDs', () => {
    const passResults = [{ text: 'Paid ₹149\nTo: chailounge@upi\nUPI transaction ID: 123456789012\nUPI transaction ID: 999988887777\n10:15 AM' }];
    const res = evaluateOcrPasses(passResults, { expectedPaise: 14900, configuredUpiId, utr: null, proofHash: 'h1', existingOrders: {}, currentOrderId: order.orderId });
    assert.equal(res.ambiguous.multipleUtrs, true);
    assert.equal(res.verified, false);
  });

  it('flags unreadable text', () => {
    const res = evaluateOcrPasses([{ text: '  ' }], { expectedPaise: 14900, configuredUpiId, utr: null, proofHash: 'h2', existingOrders: {}, currentOrderId: order.orderId });
    assert.equal(res.ambiguous.unreadable, true);
    assert.equal(res.verified, false);
  });

  after(async () => {
    await terminateOcrWorker();
  });
});

describe('Role fulfillment safety', () => {
  before(() => {
    srv.setStoragePaths({ dataDir: TEMP_DATA_DIR, uploadDir: TEMP_UPLOAD_DIR });
  });

  it('two concurrent fulfillments of one order: the second awaits and gets the real outcome', async () => {
    const order = { orderId: 'order_concurrent01', discordUserId: 'u_conc', itemId: 'pin_message', itemName: 'Pin', amount: 100 };
    await srv.updateOrders((o) => { o[order.orderId] = { ...order, status: 'proof_submitted' }; });
    const [first, second] = await Promise.all([
      srv.fulfillOrderPerks(order, { confirmedBy: 'a' }),
      srv.fulfillOrderPerks(order, { confirmedBy: 'b' }),
    ]);
    // Never a placeholder "in progress" result: both callers see the finished outcome.
    assert.equal(second.inProgress, undefined);
    assert.deepEqual(second, first);
  });

  it('a concurrent duplicate of a failing grant reports the failure, not success', async () => {
    // vip_voice_access has no DISCORD_ROLE_VIP_VOICE configured, so the grant fails.
    const order = { orderId: 'order_grantfail_dup', discordUserId: 'u_gf', itemId: 'vip_voice_access', itemName: 'VIP', amount: 14900 };
    await srv.updateOrders((o) => { o[order.orderId] = { ...order, status: 'proof_submitted' }; });
    const [admin, webhook] = await Promise.all([
      srv.fulfillOrderPerks(order, { confirmedBy: 'admin' }),
      srv.fulfillOrderPerks(order, { confirmedBy: 'webhook' }),
    ]);
    assert.ok(admin.roleGrantError, 'admin confirm must surface the grant failure');
    assert.equal(webhook.roleGrantError, admin.roleGrantError);
  });

  it('concurrent markFulfilled calls share one run and both return its outcome', async () => {
    const orderId = 'order_mf_concurrent';
    const order = { orderId, discordUserId: 'u_mf', itemId: 'vip_voice_access', itemName: 'VIP', amount: 14900, status: 'proof_submitted' };
    await srv.updateOrders((o) => { o[orderId] = order; });
    const [a, b] = await Promise.all([
      srv.markFulfilled(orderId, { utr: 'UTR1' }),
      srv.markFulfilled(orderId, { utr: 'UTR1' }),
    ]);
    assert.ok(a && b, 'both callers must receive a result object, not undefined');
    assert.deepEqual(b, a);
  });

  it('a paid order whose role grant failed is re-attempted on retry, not treated as done', async () => {
    const orderId = 'order_mf_retry';
    const order = { orderId, discordUserId: 'u_retry', itemId: 'vip_voice_access', itemName: 'VIP', amount: 14900, status: 'proof_submitted' };
    await srv.updateOrders((o) => { o[orderId] = order; });
    const first = await srv.markFulfilled(orderId, { utr: 'UTR2' });
    assert.ok(first.roleGrantError, 'first attempt fails because the role is not configured');
    assert.equal(srv.loadOrders()[orderId].status, 'fulfilled');
    assert.ok(srv.loadOrders()[orderId].roleGrantError);

    // A webhook retry must go through the grant again rather than report "already fulfilled".
    const retry = await srv.markFulfilled(orderId, { utr: 'UTR2' });
    assert.notEqual(retry.note, 'Order already fulfilled.');
    assert.ok(retry.roleGrantError, 'retry re-attempts the grant and still reports its real result');
  });

  it('a revoked order is never re-fulfilled', async () => {
    const order = { orderId: 'order_revoked01', discordUserId: 'u_rev', itemId: 'pin_message', itemName: 'Pin', amount: 100 };
    await srv.updateOrders((o) => { o[order.orderId] = { ...order, status: 'revoked', revokedAt: new Date().toISOString() }; });
    const res = await srv.fulfillOrderPerks(order, { confirmedBy: 'a' });
    assert.equal(res.roleGrantError, 'order_revoked');
    assert.equal(srv.loadOrders()[order.orderId].status, 'revoked');
  });

  it('retries transient Discord failures with backoff and stops on permanent ones', async () => {
    assert.equal(srv.isTransientDiscordError({ status: 429 }), true);
    assert.equal(srv.isTransientDiscordError({ status: 503 }), true);
    assert.equal(srv.isTransientDiscordError({ code: 'ECONNRESET' }), true);
    assert.equal(srv.isTransientDiscordError({ code: 50013, status: 403 }), false);
    assert.equal(srv.isTransientDiscordError({ code: 10011, status: 404 }), false);

    let calls = 0;
    const value = await srv.withDiscordRetry('test', async () => {
      calls += 1;
      if (calls < 3) throw Object.assign(new Error('rate limited'), { status: 429 });
      return 'ok';
    }, { baseDelayMs: 1 });
    assert.equal(value, 'ok');
    assert.equal(calls, 3);

    let permanentCalls = 0;
    await assert.rejects(srv.withDiscordRetry('test', async () => {
      permanentCalls += 1;
      throw Object.assign(new Error('Missing Permissions'), { code: 50013, status: 403 });
    }, { baseDelayMs: 1 }), /Missing Permissions/);
    assert.equal(permanentCalls, 1);
  });
});

describe('/setup upi configuration validation', () => {
  it('accepts well-formed VPAs and rejects malformed ones', () => {
    assert.equal(srv.isValidUpiVpa('shop@upi'), true);
    assert.equal(srv.isValidUpiVpa('name.last-1@okicici'), true);
    assert.equal(srv.isValidUpiVpa('no-at-sign'), false);
    assert.equal(srv.isValidUpiVpa('a@'), false);
    assert.equal(srv.isValidUpiVpa('@bank'), false);
    assert.equal(srv.isValidUpiVpa('two words@upi'), false);
    assert.equal(srv.isValidUpiVpa(''), false);
  });

  it('saved UPI configuration round-trips through the config file', () => {
    const cfg = srv.loadShopConfig();
    srv.saveShopConfig({ ...cfg, upiId: 'persist@okaxis' });
    assert.equal(srv.loadShopConfig().upiId, 'persist@okaxis');
  });
});

describe('Webhook rate-limit exclusion and membership default', () => {
  it('exempts the YouPI webhook from the /api/ limiter as Express actually sees it', async () => {
    // Mount the same limiter exactly as server.js does: app.use('/api/', limiter).
    const express = require('express');
    const rateLimit = require('express-rate-limit');
    const app = express();
    app.use('/api/', rateLimit({
      windowMs: 60 * 1000,
      limit: 1,
      standardHeaders: 'draft-7',
      legacyHeaders: false,
      skip: (req) => srv.isYoupiWebhookRequest(req),
    }));
    app.post('/api/youpi-webhook', (req, res) => res.json({ ok: true }));
    app.get('/api/other', (req, res) => res.json({ ok: true }));
    const server = app.listen(0);
    try {
      const base = `http://127.0.0.1:${server.address().port}`;
      for (let i = 0; i < 3; i += 1) {
        const r = await fetch(`${base}/api/youpi-webhook`, { method: 'POST' });
        assert.equal(r.status, 200, 'webhook retries must never be rate limited');
      }
      // Control: a normal API route with the same limit is limited after one request.
      assert.equal((await fetch(`${base}/api/other`)).status, 200);
      assert.equal((await fetch(`${base}/api/other`)).status, 429);
    } finally {
      server.close();
    }
  });

  it('matches only the webhook path, with or without a trailing slash', () => {
    assert.equal(srv.isYoupiWebhookRequest({ path: '/youpi-webhook' }), true);
    assert.equal(srv.isYoupiWebhookRequest({ path: '/youpi-webhook/' }), true);
    assert.equal(srv.isYoupiWebhookRequest({ path: '/youpi-webhook-evil' }), false);
    assert.equal(srv.isYoupiWebhookRequest({ path: '/other/youpi-webhook' }), false);
    assert.equal(srv.isYoupiWebhookRequest({ path: '/api/youpi-webhook' }), false);
  });
});
