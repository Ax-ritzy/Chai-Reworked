const { createClient } = require('redis');

const REDIS_URL = String(process.env.REDIS_URL || '').trim();
const STATE_PREFIX = 'chai:oauth:state:';
const EXCHANGE_PREFIX = 'chai:oauth:exchange:';

let redisClient = null;
let redisConnectPromise = null;

async function getRedisClient() {
  if (!REDIS_URL) return null;
  if (redisClient && redisClient.isOpen) return redisClient;
  if (!redisConnectPromise) {
    redisClient = createClient({ url: REDIS_URL });
    redisClient.on('error', (err) => {
      console.error('[oauthStore] Redis error:', err.message);
    });
    redisConnectPromise = redisClient.connect().catch((err) => {
      redisConnectPromise = null;
      throw err;
    });
  }
  await redisConnectPromise;
  return redisClient;
}

const memoryStates = new Map();
const memoryExchangeCodes = new Map();

function pruneExpired(map) {
  const now = Date.now();
  for (const [k, v] of map) {
    if (v.expiresAt < now) map.delete(k);
  }
}

async function setOAuthState(state, entry, ttlMs = 10 * 60 * 1000) {
  const payload = { ...entry, expiresAt: Date.now() + ttlMs };
  const client = await getRedisClient();
  if (client) {
    const ttlSeconds = Math.max(1, Math.ceil(ttlMs / 1000));
    await client.set(`${STATE_PREFIX}${state}`, JSON.stringify(payload), { EX: ttlSeconds });
    return;
  }
  pruneExpired(memoryStates);
  memoryStates.set(state, payload);
}

async function consumeOAuthState(state) {
  if (!state) return null;
  const client = await getRedisClient();
  if (client) {
    const raw = await client.getDel(`${STATE_PREFIX}${state}`);
    if (!raw) return null;
    try {
      return JSON.parse(raw);
    } catch {
      return null;
    }
  }
  const entry = memoryStates.get(state) || null;
  memoryStates.delete(state);
  return entry;
}

async function setExchangeCode(code, token, ttlMs = 60 * 1000) {
  const payload = { token, expiresAt: Date.now() + ttlMs };
  const client = await getRedisClient();
  if (client) {
    const ttlSeconds = Math.max(1, Math.ceil(ttlMs / 1000));
    await client.set(`${EXCHANGE_PREFIX}${code}`, JSON.stringify(payload), { EX: ttlSeconds });
    return;
  }
  pruneExpired(memoryExchangeCodes);
  memoryExchangeCodes.set(code, payload);
}

async function consumeExchangeCode(code) {
  if (!code) return null;
  const client = await getRedisClient();
  if (client) {
    const raw = await client.getDel(`${EXCHANGE_PREFIX}${code}`);
    if (!raw) return null;
    try {
      return JSON.parse(raw);
    } catch {
      return null;
    }
  }
  const entry = memoryExchangeCodes.get(code) || null;
  memoryExchangeCodes.delete(code);
  return entry;
}

async function closeOAuthStore() {
  if (redisClient && redisClient.isOpen) {
    await redisClient.quit();
  }
  redisClient = null;
  redisConnectPromise = null;
}

module.exports = {
  setOAuthState,
  consumeOAuthState,
  setExchangeCode,
  consumeExchangeCode,
  closeOAuthStore,
};
