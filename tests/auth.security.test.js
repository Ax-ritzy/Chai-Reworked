// Discord login and session security. Spawns the real server in a child process
// with tests/helpers/discordStub.js, so nothing touches the network.
const { describe, it, before, after, beforeEach, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const http = require('http');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');

const ROOT = path.join(__dirname, '..');
const STUB = path.join(__dirname, 'helpers', 'discordStub.js');
const MINUTE = 60 * 1000;
let nextPort = 4400;

function request(port, method, p, { host, headers = {}, body } = {}) {
  return new Promise((resolve, reject) => {
    const payload = body === undefined ? undefined : JSON.stringify(body);
    const h = { Host: host || `localhost:${port}`, ...headers };
    if (payload !== undefined) { h['Content-Type'] = 'application/json'; h['Content-Length'] = Buffer.byteLength(payload); }
    const r = http.request({ host: '127.0.0.1', port, method, path: p, headers: h }, (res) => {
      let text = '';
      res.on('data', (c) => (text += c));
      res.on('end', () => resolve({
        status: res.statusCode,
        location: res.headers.location || '',
        cookies: res.headers['set-cookie'] || [],
        body: text,
      }));
    });
    r.on('error', reject);
    r.setTimeout(8000, () => r.destroy(new Error('timeout')));
    if (payload !== undefined) r.write(payload);
    r.end();
  });
}

async function startServer(mode = 'dev', extraEnv = {}) {
  const port = nextPort++;
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'chai-auth-'));
  const clockFile = path.join(dataDir, 'clock-offset');
  const env = {
    ...process.env,
    PORT: String(port), CHAI_DATA_DIR: dataDir, CHAI_TEST_CLOCK_FILE: clockFile,
    DISCORD_CLIENT_ID: '123456', DISCORD_CLIENT_SECRET: '',
    DISCORD_REDIRECT_URI: `http://localhost:${port}/api/auth/discord/callback`,
    DISCORD_REQUIRE_GUILD_MEMBER: 'false', DISCORD_BOT_TOKEN: '', DISCORD_TEST_BOT_READY: 'false',
    YOUPI_API_URL: '',
  };
  delete env.FRONTEND_URL; delete env.FRONTEND_ORIGIN; delete env.NODE_ENV;
  if (mode === 'prod') {
    env.NODE_ENV = 'production';
    env.FRONTEND_URL = 'https://chai.example/';
    env.FRONTEND_ORIGIN = 'https://chai.example';
  }
  Object.assign(env, extraEnv);
  const child = spawn(process.execPath, ['-r', STUB, 'server.js'], { cwd: ROOT, env });
  const out = [];
  child.stdout.on('data', (d) => out.push(String(d)));
  child.stderr.on('data', (d) => out.push(String(d)));
  let ready = false;
  for (let i = 0; i < 150; i++) {
    if (child.exitCode !== null) {
      throw new Error(`Server exited early with code ${child.exitCode}:\n${out.join('')}`);
    }
    try { await request(port, 'GET', '/api/config'); ready = true; break; } catch { await new Promise((r) => setTimeout(r, 100)); }
  }
  if (!ready) {
    child.kill();
    throw new Error(`Server on port ${port} did not become ready within 15s:\n${out.join('')}`);
  }
  return {
    port, dataDir,
    output: () => out.join(''),
    setClockOffset: (ms) => fs.writeFileSync(clockFile, String(ms)),
    stop: () => { child.kill(); fs.rmSync(dataDir, { recursive: true, force: true }); },
  };
}

// --- helpers for the OAuth flow ---
const login = (srv, opts = {}) => request(srv.port, 'GET', '/api/auth/discord/login' + (opts.query || ''), opts);
const callback = (srv, q, opts = {}) => request(srv.port, 'GET', '/api/auth/discord/callback?' + q, opts);
const exchange = (srv, code) => request(srv.port, 'POST', '/api/auth/exchange', { body: { code } });
const stateOf = (loc) => new URL(loc).searchParams.get('state');
const codeOf = (loc) => (loc.split('#')[1] || '').match(/chai_auth=([0-9a-f]{64})/)?.[1] || null;
const isRejected = (loc, reason) => new RegExp(`#auth_error=${reason}$`).test(loc);

const cookieHeader = (cookies = []) => cookies.map((c) => c.split(';')[0]).join('; ');

async function fullLogin(srv) {
  const l = await login(srv);
  const c = await callback(srv, `code=good&state=${stateOf(l.location)}`, {
    headers: { Cookie: cookieHeader(l.cookies) },
  });
  const code = codeOf(c.location);
  if (!code) return { location: c.location, token: null };
  const ex = await exchange(srv, code);
  return { location: c.location, token: JSON.parse(ex.body).token || null };
}
const protectedGet = (srv, token) => request(srv.port, 'GET', '/api/order-status/nope',
  { headers: token ? { Authorization: `Bearer ${token}` } : {} });

// A fresh server per test: the auth rate limiter (30 requests / 15 min per IP) must not leak between tests.
describe('Discord login and session security (dev, guild gating off, bot offline)', () => {
  let srv;
  beforeEach(async () => { srv = await startServer('dev'); });
  afterEach(() => srv.stop());

  it('valid Discord account: login succeeds and the token identifies the user', async () => {
    const { token } = await fullLogin(srv);
    assert.ok(token, 'a session token must be issued');
    const me = await request(srv.port, 'GET', '/api/auth/me', { headers: { Authorization: `Bearer ${token}` } });
    assert.equal(JSON.parse(me.body).user.discordUserId, '111222333');
  });

  it('invalid OAuth code: rejected, no code or token issued', async () => {
    const l = await login(srv);
    const c = await callback(srv, `code=bad&state=${stateOf(l.location)}`, {
      headers: { Cookie: cookieHeader(l.cookies) },
    });
    assert.ok(isRejected(c.location, 'token'), c.location);
    assert.equal(codeOf(c.location), null);
  });

  it('Login CSRF: callback without matching browser nonce cookie is rejected', async () => {
    const l = await login(srv);
    const c = await callback(srv, `code=good&state=${stateOf(l.location)}`);
    assert.ok(isRejected(c.location, 'expired'), c.location);
    assert.equal(codeOf(c.location), null);
  });

  it('expired OAuth state (10 min): rejected', async () => {
    const l = await login(srv);
    srv.setClockOffset(11 * MINUTE);
    try {
      const c = await callback(srv, `code=good&state=${stateOf(l.location)}`);
      assert.ok(isRejected(c.location, 'expired'), c.location);
      assert.equal(codeOf(c.location), null);
    } finally { srv.setClockOffset(0); }
  });

  it('modified OAuth state: rejected', async () => {
    const l = await login(srv);
    const c = await callback(srv, `code=good&state=${stateOf(l.location)}ff`);
    assert.ok(isRejected(c.location, 'expired'), c.location);
    assert.equal(codeOf(c.location), null);
  });

  it('OAuth state is single use', async () => {
    const l = await login(srv);
    const s = stateOf(l.location);
    await callback(srv, `code=good&state=${s}`);
    const again = await callback(srv, `code=good&state=${s}`);
    assert.ok(isRejected(again.location, 'expired'), again.location);
  });

  it('invalid callback URL (return_to outside the allowlist): login rejected with 400', async () => {
    const l = await login(srv, { query: '?return_to=' + encodeURIComponent('https://evil.example/steal') });
    assert.equal(l.status, 400);
    assert.equal(JSON.parse(l.body).error, 'invalid_return_url');
  });

  it('allowed return_to is honoured', async () => {
    const l = await login(srv, { query: '?return_to=' + encodeURIComponent('http://localhost:3000/shop') });
    assert.equal(l.status, 302);
    const c = await callback(srv, `code=good&state=${stateOf(l.location)}`);
    assert.ok(c.location.startsWith('http://localhost:3000/'), c.location);
  });

  it('spoofed Host header cannot redirect the login result to another domain', async () => {
    const l = await login(srv, { host: 'evil.example' });
    const c = await callback(srv, `code=good&state=${stateOf(l.location)}`, { host: 'evil.example' });
    assert.ok(!c.location.includes('evil.example'), c.location);
  });

  it('exchange code is single use', async () => {
    const l = await login(srv);
    const c = await callback(srv, `code=good&state=${stateOf(l.location)}`, {
      headers: { Cookie: cookieHeader(l.cookies) },
    });
    const code = codeOf(c.location);
    assert.equal((await exchange(srv, code)).status, 200);
    assert.equal((await exchange(srv, code)).status, 401);
  });

  it('exchange code expires after 60 seconds', async () => {
    const l = await login(srv);
    const c = await callback(srv, `code=good&state=${stateOf(l.location)}`);
    const code = codeOf(c.location);
    srv.setClockOffset(61 * 1000);
    try {
      assert.equal((await exchange(srv, code)).status, 401);
    } finally { srv.setClockOffset(0); }
  });

  it('no session token appears in any redirect URL or in server output', async () => {
    const l = await login(srv);
    const c = await callback(srv, `code=good&state=${stateOf(l.location)}`);
    const { token } = await fullLogin(srv);
    assert.ok(!c.location.includes('chai_token'), 'old token fragment must be gone');
    assert.ok(!c.location.includes(token));
    assert.ok(!srv.output().includes(token), 'token must not be logged');
  });

  it('valid token works on a protected route', async () => {
    const { token } = await fullLogin(srv);
    assert.notEqual((await protectedGet(srv, token)).status, 401);
  });

  it('modified session token: 401', async () => {
    const { token } = await fullLogin(srv);
    const modified = token.slice(0, -1) + (token.endsWith('0') ? '1' : '0');
    assert.equal((await protectedGet(srv, modified)).status, 401);
  });

  it('logged-out session token: 401', async () => {
    const { token } = await fullLogin(srv);
    await request(srv.port, 'POST', '/api/auth/logout', { headers: { Authorization: `Bearer ${token}` } });
    assert.equal((await protectedGet(srv, token)).status, 401);
  });

  it('expired session token: 401', async () => {
    const { token } = await fullLogin(srv);
    const file = path.join(srv.dataDir, 'sessions.json');
    const sessions = JSON.parse(fs.readFileSync(file, 'utf8'));
    assert.equal(sessions[token], undefined, 'raw session token must not be stored in sessions.json');
    const tokenHash = require('crypto').createHash('sha256').update(token).digest('hex');
    assert.ok(sessions[tokenHash], 'hashed session token must be stored in sessions.json');
    sessions[tokenHash].expiresAt = Date.now() - 1000;
    fs.writeFileSync(file, JSON.stringify(sessions));
    assert.equal((await protectedGet(srv, token)).status, 401);
  });

  it('logins from multiple browsers get independent sessions; logging out one leaves the other', async () => {
    const a = (await fullLogin(srv)).token;
    const b = (await fullLogin(srv)).token;
    assert.notEqual(a, b);
    await request(srv.port, 'POST', '/api/auth/logout', { headers: { Authorization: `Bearer ${a}` } });
    assert.equal((await protectedGet(srv, a)).status, 401);
    assert.notEqual((await protectedGet(srv, b)).status, 401);
  });

  it('session fixation: a token supplied before login is not adopted', async () => {
    const fixed = 'a'.repeat(64);
    const l = await login(srv);
    const c = await callback(srv, `code=good&state=${stateOf(l.location)}`, {
      headers: { Authorization: `Bearer ${fixed}`, Cookie: cookieHeader(l.cookies) },
    });
    const issued = JSON.parse((await exchange(srv, codeOf(c.location))).body).token;
    assert.ok(issued && issued !== fixed);
    assert.equal((await protectedGet(srv, fixed)).status, 401);
  });
});

describe('Guild gating: bot online, membership required', () => {
  const env = { DISCORD_REQUIRE_GUILD_MEMBER: 'true', DISCORD_GUILD_ID: '999', DISCORD_BOT_TOKEN: 'test-bot-token', DISCORD_TEST_BOT_READY: 'true' };

  it('non-server member: rejected', async () => {
    const srv = await startServer('dev', { ...env, DISCORD_TEST_MEMBERS: '555000111' });
    try {
      const { location, token } = await fullLogin(srv);
      assert.ok(isRejected(location, 'not_member'), location);
      assert.equal(token, null);
    } finally { srv.stop(); }
  });

  it('server member: login succeeds', async () => {
    const srv = await startServer('dev', { ...env, DISCORD_TEST_MEMBERS: '111222333' });
    try {
      const { token } = await fullLogin(srv);
      assert.ok(token, 'member must receive a session');
    } finally { srv.stop(); }
  });

  it('bot offline while gating is on: fails closed', async () => {
    const srv = await startServer('dev', { ...env, DISCORD_BOT_TOKEN: '', DISCORD_TEST_BOT_READY: 'false', DISCORD_TEST_MEMBERS: '111222333' });
    try {
      const { location, token } = await fullLogin(srv);
      assert.ok(isRejected(location, 'server'), location);
      assert.equal(token, null);
    } finally { srv.stop(); }
  });
});

describe('Host header and return URL (production)', () => {
  let srv;
  before(async () => { srv = await startServer('prod'); });
  after(() => srv.stop());

  it('redirects are pinned to FRONTEND_URL regardless of Host header', async () => {
    const l = await login(srv, { host: 'evil.example' });
    const c = await callback(srv, `error=access_denied&state=${stateOf(l.location)}`, { host: 'evil.example' });
    assert.ok(c.location.startsWith('https://chai.example/'), c.location);
  });

  it('invalid return_to is rejected', async () => {
    const l = await login(srv, { query: '?return_to=' + encodeURIComponent('https://evil.example/') });
    assert.equal(l.status, 400);
  });

  it('sets Secure on chai_vid cookie and enforces HTTPS when x-forwarded-proto is http', async () => {
    const visit = await request(srv.port, 'POST', '/api/visit', {
      headers: { 'X-Forwarded-Proto': 'https' },
      body: { path: '/' },
    });
    assert.equal(visit.status, 200);
    const vidCookie = visit.cookies.find((c) => c.startsWith('chai_vid='));
    assert.ok(vidCookie, 'chai_vid cookie must be set');
    assert.match(vidCookie, /;\s*Secure\b/i, `chai_vid must have Secure flag in production: ${vidCookie}`);

    const httpGet = await request(srv.port, 'GET', '/api/config', {
      headers: { 'X-Forwarded-Proto': 'http' },
    });
    assert.equal(httpGet.status, 308);
    assert.ok(httpGet.location.startsWith('https://'), httpGet.location);
  });
});
