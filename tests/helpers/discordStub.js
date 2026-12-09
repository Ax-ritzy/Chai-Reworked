// Test-only preload (node -r). Replaces Discord's network endpoints so the real
// OAuth and guild-membership code paths run offline.
//   CHAI_TEST_CLOCK_FILE    file holding a ms offset added to Date.now()
//   DISCORD_TEST_MEMBERS    comma-separated Discord IDs that are guild members
//   DISCORD_TEST_BOT_READY  'true' to pretend the bot is connected
const fs = require('fs');

const clockFile = process.env.CHAI_TEST_CLOCK_FILE;
if (clockFile) {
  const realNow = Date.now.bind(Date);
  Date.now = () => realNow() + (fs.existsSync(clockFile) ? Number(fs.readFileSync(clockFile, 'utf8')) || 0 : 0);
}

const json = (body, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

const originalFetch = global.fetch;
global.fetch = async (url, opts = {}) => {
  const u = String(url);
  if (u.startsWith('https://discord.com/api/oauth2/token')) {
    return String(opts.body).includes('code=good')
      ? json({ access_token: 'AT_good', scope: 'identify' })
      : json({ error: 'invalid_grant', error_description: 'Invalid "code" in request.' }, 400);
  }
  if (u.startsWith('https://discord.com/api/users/@me')) {
    return opts.headers?.Authorization === 'Bearer AT_good'
      ? json({ id: '111222333', username: 'tester', global_name: 'Tester', avatar: null, banner: null })
      : json({ message: '401: Unauthorized' }, 401);
  }
  return originalFetch(url, opts);
};

const djs = require('discord.js');
const members = () => new Set((process.env.DISCORD_TEST_MEMBERS || '').split(',').map((s) => s.trim()).filter(Boolean));
djs.Client.prototype.login = async () => 'test-token';
djs.Client.prototype.isReady = function () { return process.env.DISCORD_TEST_BOT_READY === 'true'; };
djs.GuildManager.prototype.fetch = async function (id) {
  const m = members();
  return {
    id,
    members: {
      cache: new Map(),
      fetch: async (uid) => { if (m.has(uid)) return { id: uid }; throw new Error('Unknown Member'); },
    },
  };
};
