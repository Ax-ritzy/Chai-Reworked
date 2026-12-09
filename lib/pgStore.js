const { Pool } = require('pg');

let pool = null;
let poolUrl = '';
let schemaPromise = null;

function getDatabaseUrl() {
  return String(process.env.DATABASE_URL || '').trim();
}

function getPool() {
  const url = getDatabaseUrl();
  if (!url) return null;
  if (!pool || poolUrl !== url) {
    if (pool) {
      pool.end().catch(() => {});
      schemaPromise = null;
    }
    poolUrl = url;
    pool = new Pool({ connectionString: url });
    pool.on('error', (err) => {
      console.error('[pgStore] Unexpected PostgreSQL pool error:', err.message);
    });
  }
  return pool;
}

async function ensureSchema() {
  const p = getPool();
  if (!p) return null;
  if (!schemaPromise) {
    schemaPromise = p.query(`
      CREATE TABLE IF NOT EXISTS chai_kv_store (
        store_key TEXT PRIMARY KEY,
        data JSONB NOT NULL,
        updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );
    `).catch((err) => {
      schemaPromise = null;
      throw err;
    });
  }
  await schemaPromise;
  return p;
}

function cloneFallback(fallback) {
  return Array.isArray(fallback)
    ? [...fallback]
    : (fallback && typeof fallback === 'object' ? { ...fallback } : fallback);
}

async function readStore(key, fallback) {
  const p = await ensureSchema();
  if (!p) return cloneFallback(fallback);
  const res = await p.query('SELECT data FROM chai_kv_store WHERE store_key = $1', [key]);
  if (!res.rows.length) return cloneFallback(fallback);
  return res.rows[0].data;
}

async function writeStore(key, data) {
  const p = await ensureSchema();
  if (!p) return data;
  await p.query(
    `INSERT INTO chai_kv_store (store_key, data, updated_at)
     VALUES ($1, $2::jsonb, NOW())
     ON CONFLICT (store_key) DO UPDATE SET data = EXCLUDED.data, updated_at = NOW()`,
    [key, JSON.stringify(data)]
  );
  return data;
}

async function updateStore(key, fallback, mutator) {
  const p = await ensureSchema();
  if (!p) return cloneFallback(fallback);
  const initialFallback = cloneFallback(fallback);
  const client = await p.connect();
  try {
    await client.query('BEGIN');
    // Ensure the row exists before SELECT ... FOR UPDATE so concurrent first-time
    // writers serialize on the row lock instead of reading fallback and overwriting.
    await client.query(
      `INSERT INTO chai_kv_store (store_key, data, updated_at)
       VALUES ($1, $2::jsonb, NOW())
       ON CONFLICT (store_key) DO NOTHING`,
      [key, JSON.stringify(initialFallback)]
    );
    const res = await client.query(
      'SELECT data FROM chai_kv_store WHERE store_key = $1 FOR UPDATE',
      [key]
    );
    const current = res.rows.length ? res.rows[0].data : cloneFallback(fallback);
    const updated = await mutator(current);
    const toWrite = updated === undefined ? current : updated;
    await client.query(
      'UPDATE chai_kv_store SET data = $2::jsonb, updated_at = NOW() WHERE store_key = $1',
      [key, JSON.stringify(toWrite)]
    );
    await client.query('COMMIT');
    return toWrite;
  } catch (err) {
    try { await client.query('ROLLBACK'); } catch {}
    throw err;
  } finally {
    client.release();
  }
}

async function closePgStore() {
  if (pool) {
    await pool.end();
    pool = null;
    poolUrl = '';
    schemaPromise = null;
  }
}

module.exports = {
  isPgEnabled: () => Boolean(getDatabaseUrl()),
  ensureSchema,
  readStore,
  writeStore,
  updateStore,
  closePgStore,
};
