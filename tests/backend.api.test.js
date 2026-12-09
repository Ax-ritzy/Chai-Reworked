const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const sharp = require('sharp');

const TEMP_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'chai-backend-test-'));
const TEMP_UPLOAD_DIR = path.join(TEMP_DATA_DIR, 'uploads');
const TEST_WEBHOOK_SECRET = 'test-youpi-webhook-secret-12345';

// Configure isolated storage & test environment BEFORE requiring server.js
process.env.CHAI_DATA_DIR = TEMP_DATA_DIR;
process.env.CHAI_UPLOAD_DIR = TEMP_UPLOAD_DIR;
process.env.SKIP_DISCORD_LOGIN = 'true';
process.env.YOUPI_WEBHOOK_SECRET = TEST_WEBHOOK_SECRET;
process.env.DISCORD_REQUIRE_GUILD_MEMBER = 'false';

const srv = require('../server');
const { terminateOcrWorker } = require('../lib/paymentProofVerifier');

let httpServer;
let baseUrl;

function signYoupi(rawBody, ts = Date.now(), secret = TEST_WEBHOOK_SECRET) {
  const sig = 'sha256=' + crypto.createHmac('sha256', secret).update(rawBody, 'utf8').digest('hex');
  return {
    'Content-Type': 'application/json',
    'x-gateway-timestamp': String(ts),
    'x-gateway-signature': sig,
  };
}

async function reqJson(urlPath, opts = {}) {
  const res = await fetch(`${baseUrl}${urlPath}`, {
    redirect: 'manual',
    ...opts,
  });
  const text = await res.text();
  let json = null;
  try { json = JSON.parse(text); } catch {}
  return { status: res.status, headers: res.headers, text, json };
}

describe('Backend server helpers & isolated HTTP integration', () => {
  before(async () => {
    srv.setStoragePaths({ dataDir: TEMP_DATA_DIR, uploadDir: TEMP_UPLOAD_DIR });
    httpServer = srv.startServer({ port: 0, skipDiscordLogin: true });
    await new Promise((resolve) => {
      if (httpServer.listening) return resolve();
      httpServer.once('listening', resolve);
    });
    const addr = httpServer.address();
    baseUrl = `http://127.0.0.1:${addr.port}`;
  });

  after(async () => {
    if (httpServer) {
      if (typeof httpServer.closeAllConnections === 'function') httpServer.closeAllConnections();
      await new Promise((resolve) => httpServer.close(resolve));
    }
    await terminateOcrWorker();
    fs.rmSync(TEMP_DATA_DIR, { recursive: true, force: true });
  });

  it('helper functions validate UPI VPAs, normalize Discord role names, and resolve fallback role envs', () => {
    assert.equal(srv.isValidUpiVpa('shop@okicici'), true);
    assert.equal(srv.isValidUpiVpa('9947432711@fam'), true);
    assert.equal(srv.isValidUpiVpa('invalid-vpa'), false);
    assert.equal(srv.isValidUpiVpa('a@b'), false);

    assert.equal(srv.normalizeRoleName('✦ 𝐂𝐨-𝐎𝐰𝐧𝐞𝐫!'), 'co owner');
    assert.equal(srv.normalizeRoleName('  Chai  Verified  '), 'chai verified');

    const prevPrimary = process.env.DISCORD_ROLE_LEGENDARY;
    const prevFallback = process.env.DISCORD_ROLE_CUSTOM_COLOUR;
    try {
      process.env.DISCORD_ROLE_LEGENDARY = '';
      process.env.DISCORD_ROLE_CUSTOM_COLOUR = 'fallback_role_123';
      assert.equal(srv.getItemRoleId(srv.SHOP_ITEMS.custom_role_colour), 'fallback_role_123');
      process.env.DISCORD_ROLE_LEGENDARY = 'primary_role_456';
      assert.equal(srv.getItemRoleId(srv.SHOP_ITEMS.custom_role_colour), 'primary_role_456');
    } finally {
      if (prevPrimary === undefined) delete process.env.DISCORD_ROLE_LEGENDARY;
      else process.env.DISCORD_ROLE_LEGENDARY = prevPrimary;
      if (prevFallback === undefined) delete process.env.DISCORD_ROLE_CUSTOM_COLOUR;
      else process.env.DISCORD_ROLE_CUSTOM_COLOUR = prevFallback;
    }
  });

  it('serves static HTML, JS, CSS, and assets with 200 OK and CSP header', async () => {
    for (const p of [
      '/',
      '/index.html',
      '/shop.html',
      '/chai-lounge.html',
      '/public/js/theme.js',
      '/public/js/shop.js',
      '/public/styles/tokens.css',
      '/public/assets/hero-kettle.jpg',
      '/public/assets/hero-kettle-light.jpg',
    ]) {
      const res = await fetch(`${baseUrl}${p}`);
      assert.equal(res.status, 200, `Expected 200 for ${p}, got ${res.status}`);
      await res.arrayBuffer();
    }

    const rootRes = await reqJson('/');
    assert.ok(rootRes.headers.get('content-security-policy'), 'Expected CSP header from helmet');
  });

  it('GET /api/config returns shop prices and metadata without leaking UPI_ID or secrets', async () => {
    const res = await reqJson('/api/config');
    assert.equal(res.status, 200);
    assert.equal(typeof res.json.payeeName, 'string');
    assert.equal(typeof res.json.discordOAuthReady, 'boolean');
    assert.equal(res.json.prices.regulars_badge, srv.SHOP_ITEMS.regulars_badge.amount);
    assert.equal(res.json.prices.custom_role_colour, srv.SHOP_ITEMS.custom_role_colour.amount);
    assert.equal(res.json.prices.pin_message, srv.SHOP_ITEMS.pin_message.amount);
    assert.equal(res.json.prices.vip_voice_access, srv.SHOP_ITEMS.vip_voice_access.amount);
    assert.equal(res.json.upiId, undefined);
  });

  it('session lifecycle (/api/auth/me, case-insensitive bearer, /api/auth/logout) and /api/visit cookie tracking work cleanly', async () => {
    const anon = await reqJson('/api/auth/me');
    assert.equal(anon.status, 200);
    assert.equal(anon.json.user, null);

    // Seed isolated user + session
    const users = srv.loadUsers();
    users['u_100'] = { discordUserId: 'u_100', username: 'chai_tester', displayName: 'Chai Tester', avatar: null };
    srv.saveUsers(users);
    const token = srv.createSession({ role: 'user', discordUserId: 'u_100' });

    const me = await reqJson('/api/auth/me', {
      headers: { Authorization: `bearer ${token}` },
    });
    assert.equal(me.status, 200);
    assert.equal(me.json.user.discordUserId, 'u_100');
    assert.equal(me.json.user.displayName, 'Chai Tester');

    // First visit sets chai_vid cookie
    const v1 = await reqJson('/api/visit', {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}` },
    });
    assert.equal(v1.status, 200);
    assert.equal(v1.json.returning, false);
    const setCookie = v1.headers.get('set-cookie') || '';
    const vidMatch = setCookie.match(/chai_vid=([a-f0-9]+)/i);
    assert.ok(vidMatch, 'Expected Set-Cookie chai_vid');

    // Second visit with cookie returns returning: true
    const v2 = await reqJson('/api/visit', {
      method: 'POST',
      headers: { Cookie: `chai_vid=${vidMatch[1]}`, Authorization: `Bearer ${token}` },
    });
    assert.equal(v2.status, 200);
    assert.equal(v2.json.returning, true);
    assert.equal(srv.loadVisitors()[vidMatch[1]].totalVisits, 2);

    // Logout invalidates token
    const logout = await reqJson('/api/auth/logout', {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}` },
    });
    assert.equal(logout.status, 200);
    const afterLogout = await reqJson('/api/auth/me', {
      headers: { Authorization: `Bearer ${token}` },
    });
    assert.equal(afterLogout.json.user, null);
  });

  it('checkout order creation, prototype-key rejection, proof upload validation, and 409 already-fulfilled guard work without touching live files', async () => {
    // Unauthenticated buy attempt -> 401 + recorded in temp attempts.json
    const unauth = await reqJson('/api/create-order', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ itemId: 'regulars_badge' }),
    });
    assert.equal(unauth.status, 401);
    assert.equal(unauth.json.error, 'login_required');

    const users = srv.loadUsers();
    users['u_buyer'] = { discordUserId: 'u_buyer', username: 'buyer', displayName: 'Buyer', avatar: null };
    users['u_other'] = { discordUserId: 'u_other', username: 'other', displayName: 'Other', avatar: null };
    srv.saveUsers(users);
    const buyerToken = srv.createSession({ role: 'user', discordUserId: 'u_buyer' });
    const otherToken = srv.createSession({ role: 'user', discordUserId: 'u_other' });

    // Unknown and prototype-pollution item IDs -> 400
    for (const badItem of ['nonexistent', '__proto__', 'constructor', 'toString']) {
      const badRes = await reqJson('/api/create-order', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${buyerToken}` },
        body: JSON.stringify({ itemId: badItem }),
      });
      assert.equal(badRes.status, 400, `Expected 400 for itemId=${badItem}`);
    }

    // Valid order creation
    const created = await reqJson('/api/create-order', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${buyerToken}` },
      body: JSON.stringify({ itemId: 'pin_message' }),
    });
    assert.equal(created.status, 200);
    assert.match(created.json.orderId, /^order_[a-f0-9]+$/);
    assert.equal(created.json.amount, srv.SHOP_ITEMS.pin_message.amount);
    const orderId = created.json.orderId;

    // Order status endpoint requires login, rejects prototype keys, rejects
    // other buyers' orders (both as 404 so order IDs can't be probed), and
    // returns the order only to the buyer who owns it.
    const anonStatus = await reqJson(`/api/order-status/${orderId}`);
    assert.equal(anonStatus.status, 401);
    const protoStatus = await reqJson('/api/order-status/toString', {
      headers: { Authorization: `Bearer ${buyerToken}` },
    });
    assert.equal(protoStatus.status, 404);
    const wrongOwnerStatus = await reqJson(`/api/order-status/${orderId}`, {
      headers: { Authorization: `Bearer ${otherToken}` },
    });
    assert.equal(wrongOwnerStatus.status, 404);
    const okStatus = await reqJson(`/api/order-status/${orderId}`, {
      headers: { Authorization: `Bearer ${buyerToken}` },
    });
    assert.equal(okStatus.status, 200);
    assert.equal(okStatus.json.status, 'awaiting_payment');

    // Proof upload rejects wrong owner, SVG mime, and non-image mime
    const wrongOwner = await reqJson('/api/payment-proof', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${otherToken}` },
      body: JSON.stringify({ orderId, mimeType: 'image/png', data: 'aGVsbG8=' }),
    });
    assert.equal(wrongOwner.status, 404);

    const svgReject = await reqJson('/api/payment-proof', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${buyerToken}` },
      body: JSON.stringify({ orderId, mimeType: 'image/svg+xml', data: Buffer.from('<svg></svg>').toString('base64') }),
    });
    assert.equal(svgReject.status, 400);

    // Valid PNG upload stores proof in TEMP_UPLOAD_DIR and updates status
    const pngBuf = await sharp({
      create: { width: 120, height: 60, channels: 3, background: { r: 255, g: 255, b: 255 } },
    }).png().toBuffer();

    const uploadRes = await reqJson('/api/payment-proof', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${buyerToken}` },
      body: JSON.stringify({ orderId, mimeType: 'image/png', data: pngBuf.toString('base64') }),
    });
    assert.equal(uploadRes.status, 200);
    assert.equal(uploadRes.json.ok, true);
    assert.equal(uploadRes.json.status, 'proof_submitted');
    assert.ok(fs.existsSync(path.join(TEMP_UPLOAD_DIR, `${orderId}.png`)));

    // Mark fulfilled, then verify re-uploading proof returns 409 and fulfillOrderPerks is idempotent
    await srv.updateOrders((orders) => {
      orders[orderId].status = 'fulfilled';
      orders[orderId].confirmedBy = 'auto_ocr';
      orders[orderId].roleGrantError = null;
      orders[orderId].expiresAt = new Date(Date.now() + 10 * 24 * 60 * 60 * 1000).toISOString();
    });
    const reupload = await reqJson('/api/payment-proof', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${buyerToken}` },
      body: JSON.stringify({ orderId, mimeType: 'image/png', data: pngBuf.toString('base64') }),
    });
    assert.equal(reupload.status, 409);

    const idem = await srv.fulfillOrderPerks(srv.loadOrders()[orderId], { confirmedBy: 'test' });
    assert.equal(idem.note, 'Order already fulfilled.');

    // Concurrent proof upload on an awaiting_payment order returns 409 for the duplicate in-flight call
    const created2 = await reqJson('/api/create-order', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${buyerToken}` },
      body: JSON.stringify({ itemId: 'pin_message' }),
    });
    assert.equal(created2.status, 200);
    const oid2 = created2.json.orderId;
    const body2 = JSON.stringify({ orderId: oid2, mimeType: 'image/png', data: pngBuf.toString('base64') });
    const [p1, p2] = await Promise.all([
      reqJson('/api/payment-proof', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${buyerToken}` },
        body: body2,
      }),
      reqJson('/api/payment-proof', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${buyerToken}` },
        body: body2,
      }),
    ]);
    const statuses = [p1.status, p2.status].sort((a, b) => a - b);
    assert.deepEqual(statuses, [200, 409], `Expected one 200 and one 409, got ${statuses.join(', ')}`);
  });

  it('OAuth login escapes Host header XSS when unconfigured, redirects with PKCE when configured, and callback handles invalid state/error', async () => {
    const prevClientId = process.env.DISCORD_CLIENT_ID;
    const prevSecret = process.env.DISCORD_CLIENT_SECRET;
    try {
      process.env.DISCORD_CLIENT_ID = '';
      const uncfg = await reqJson('/api/auth/discord/login', {
        headers: { Host: '127.0.0.1<script>alert(1)</script>' },
      });
      assert.equal(uncfg.status, 503);
      assert.ok(!uncfg.text.includes('<script>alert(1)</script>'), 'Host header must be HTML-escaped');

      process.env.DISCORD_CLIENT_ID = '1234567890';
      process.env.DISCORD_CLIENT_SECRET = '';
      const redir = await reqJson('/api/auth/discord/login');
      assert.equal(redir.status, 302);
      const loc = redir.headers.get('location') || '';
      assert.match(loc, /^https:\/\/discord\.com\/oauth2\/authorize\?/);
      assert.match(loc, /code_challenge=/);
      assert.match(loc, /code_challenge_method=S256/);

      const denied = await reqJson('/api/auth/discord/callback?error=access_denied');
      assert.equal(denied.status, 302);
      assert.match(denied.headers.get('location') || '', /#auth_error=denied$/);

      const badState = await reqJson('/api/auth/discord/callback?code=abc&state=bogus');
      assert.equal(badState.status, 302);
      assert.match(badState.headers.get('location') || '', /#auth_error=expired$/);
    } finally {
      if (prevClientId === undefined) delete process.env.DISCORD_CLIENT_ID;
      else process.env.DISCORD_CLIENT_ID = prevClientId;
      if (prevSecret === undefined) delete process.env.DISCORD_CLIENT_SECRET;
      else process.env.DISCORD_CLIENT_SECRET = prevSecret;
    }
  });

  it('/api/youpi-webhook enforces HMAC signature, timestamp skew, finite amount, malformed JSON 400, deduplication, and fulfillment', async () => {
    const orders = srv.loadOrders();
    orders['order_youpi_1'] = {
      orderId: 'order_youpi_1',
      type: 'youpi',
      itemId: 'vip_voice_access',
      itemName: 'VIP Voice Access',
      username: 'Buyer',
      discordUserId: 'u_buyer',
      amount: 14900,
      status: 'awaiting_payment',
      createdAt: new Date().toISOString(),
    };
    srv.saveOrders(orders);

    // Invalid signature -> 401
    const badSig = await reqJson('/api/youpi-webhook', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-gateway-timestamp': String(Date.now()), 'x-gateway-signature': 'sha256=deadbeef' },
      body: '{}',
    });
    assert.equal(badSig.status, 401);

    // Expired timestamp -> 401
    const staleBody = JSON.stringify({ event: 'SUCCESS', orderId: 'order_youpi_1', amountPaise: 14900 });
    const staleRes = await reqJson('/api/youpi-webhook', {
      method: 'POST',
      headers: signYoupi(staleBody, Date.now() - 10 * 60 * 1000),
      body: staleBody,
    });
    assert.equal(staleRes.status, 401);

    // Malformed JSON -> 400 (not 500)
    const malformed = '{bad json';
    const badJsonRes = await reqJson('/api/youpi-webhook', {
      method: 'POST',
      headers: signYoupi(malformed),
      body: malformed,
    });
    assert.equal(badJsonRes.status, 400);

    // Missing/NaN amountPaise -> 400 amount mismatch
    const nanBody = JSON.stringify({ event: 'SUCCESS', method: 'UPI', orderId: 'order_youpi_1', amountPaise: 'not-a-number' });
    const nanRes = await reqJson('/api/youpi-webhook', {
      method: 'POST',
      headers: signYoupi(nanBody),
      body: nanBody,
    });
    assert.equal(nanRes.status, 400);

    // Valid signed payment, but the role cannot be granted in this environment
    // (no role configured / Discord not connected). The webhook must NOT acknowledge
    // success, and must NOT mark the delivery handled, so the gateway retries.
    const okBody = JSON.stringify({
      event: 'SUCCESS',
      method: 'UPI',
      orderId: 'order_youpi_1',
      amountPaise: 14900,
      utr: '999888777666',
      paymentId: 'pay_1',
    });
    const okHeaders = { ...signYoupi(okBody), 'x-gateway-delivery-id': 'deliv_1' };
    const failRes = await reqJson('/api/youpi-webhook', { method: 'POST', headers: okHeaders, body: okBody });
    assert.equal(failRes.status, 502);
    assert.equal(failRes.json.fulfilled, undefined);
    assert.equal(srv.loadOrders()['order_youpi_1'].status, 'fulfilled');
    assert.ok(srv.loadOrders()['order_youpi_1'].roleGrantError, 'grant failure is recorded on the order');

    // The retry of the same delivery is re-processed (not short-circuited as a duplicate).
    const retryRes = await reqJson('/api/youpi-webhook', { method: 'POST', headers: okHeaders, body: okBody });
    assert.equal(retryRes.status, 502);
    assert.equal(retryRes.json.duplicate, undefined);

    // An order that is already paid AND granted is a harmless duplicate.
    const granted = srv.loadOrders();
    granted['order_youpi_done'] = {
      orderId: 'order_youpi_done', type: 'youpi', itemId: 'vip_voice_access', itemName: 'VIP Voice Access',
      username: 'Buyer', discordUserId: 'u_buyer2', amount: 14900, status: 'fulfilled',
      roleGrantError: null, createdAt: new Date().toISOString(),
    };
    srv.saveOrders(granted);
    const doneBody = JSON.stringify({ event: 'SUCCESS', method: 'UPI', orderId: 'order_youpi_done', amountPaise: 14900 });
    const dupRes = await reqJson('/api/youpi-webhook', { method: 'POST', headers: signYoupi(doneBody), body: doneBody });
    assert.equal(dupRes.status, 200);
    assert.equal(dupRes.json.duplicate, true);
  });

  it('/api/members and /api/voice-channels return 503 cleanly when Discord bot is offline', async () => {
    const m = await reqJson('/api/members');
    assert.equal(m.status, 503);
    assert.equal(m.json.error, 'discord bot starting up');

    const vc = await reqJson('/api/voice-channels');
    assert.equal(vc.status, 503);
    assert.equal(vc.json.error, 'discord bot starting up');
  });

  it('corrupt JSON storage creates a .corrupt backup instead of silently overwriting', () => {
    const ordersPath = path.join(TEMP_DATA_DIR, 'orders.json');
    fs.writeFileSync(ordersPath, '{corrupted_json');
    const loaded = srv.loadOrders();
    assert.deepEqual(loaded, {});
    const backups = fs.readdirSync(TEMP_DATA_DIR).filter((f) => f.startsWith('orders.json.corrupt-'));
    assert.ok(backups.length >= 1, 'Expected corrupt backup file to be created');
  });
});
