// Persistent, retrying delivery queue for audit events.
//
// Each event is written to disk before its first send attempt, so a crash, a
// restart, or a Discord outage cannot silently drop it. A delivered event is
// removed. An event that keeps failing is dead-lettered: it stays on disk, is
// visible through stats(), and can be requeued with retryDeadLetters(). Nothing
// is discarded automatically.
//
// Delivery is at-least-once. If the process dies after Discord accepts a message
// but before the removal is persisted, that event is sent again after restart.

const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const pgStore = require('./pgStore');

// Discord error codes that cannot succeed on retry (bad target or invalid body).
const PERMANENT_DISCORD_CODES = new Set([10003, 50006, 50035]);

class DeferredDelivery extends Error {
  constructor(message) {
    super(message);
    this.name = 'DeferredDelivery';
    this.deferred = true;
  }
}

const isDeferred = (err) => Boolean(err && err.deferred);
const isPermanent = (err) => Boolean(err && (err.permanent || PERMANENT_DISCORD_CODES.has(err.code)));

function getSpillFile(file) {
  if (!file) return null;
  const hash = crypto.createHash('sha256').update(path.resolve(file)).digest('hex').slice(0, 16);
  return path.join(os.tmpdir(), `chai-audit-outbox-${hash}.recovery.json`);
}

function readQueueFile(file, log, label) {
  if (!file || !fs.existsSync(file)) return [];
  const raw = fs.readFileSync(file, 'utf8');
  if (!raw.trim()) return [];
  try {
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed.entries) ? parsed.entries : [];
  } catch (err) {
    // Keep the unreadable file as a backup; the next write replaces it.
    const backup = `${file}.corrupt-${Date.now()}`;
    try { fs.copyFileSync(file, backup); } catch {}
    log.error(`[audit-outbox] Could not parse ${label} (${path.basename(file)}); backed up to ${path.basename(backup)}:`, err.message);
    return [];
  }
}

function readQueue(file, spillFiles, log) {
  const primary = readQueueFile(file, log, 'queue');
  const spills = Array.isArray(spillFiles) ? spillFiles : (spillFiles ? [spillFiles] : []);
  const seen = new Set(primary.map((e) => e && e.id).filter(Boolean));
  const merged = [...primary];
  let added = false;
  let anySpillEntries = false;
  for (const sf of spills) {
    const spill = sf ? readQueueFile(sf, log, 'recovery queue') : [];
    if (spill.length > 0) anySpillEntries = true;
    for (const entry of spill) {
      if (entry && entry.id && !seen.has(entry.id)) {
        seen.add(entry.id);
        merged.push(entry);
        added = true;
      }
    }
  }
  return { entries: merged, recoveredFromSpill: added || (anySpillEntries && primary.length === 0) };
}

function writeQueue(file, entries, { mode = 0o600, dirMode = 0o700 } = {}) {
  if (!file) return;
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: dirMode });
  const tmp = `${file}.${process.pid}.${crypto.randomBytes(4).toString('hex')}.tmp`;
  try {
    fs.writeFileSync(tmp, JSON.stringify({ version: 1, entries }, null, 2), { mode });
    try { fs.chmodSync(tmp, mode); } catch {}
    fs.renameSync(tmp, file);
    try { fs.chmodSync(file, mode); } catch {}
  } catch (err) {
    try { if (fs.existsSync(tmp)) fs.unlinkSync(tmp); } catch {}
    throw err;
  }
}

/**
 * @param {object} opts
 * @param {string|null} opts.file        JSON file backing the queue. null = memory only.
 * @param {(entry, payload) => Promise<void>} opts.deliver
 *        Throws a DeferredDelivery (via deferred()) when the target is not ready;
 *        that does not consume an attempt. Throws a permanent error (err.permanent
 *        or a code in PERMANENT_DISCORD_CODES) to dead-letter immediately.
 * @param {(entry) => void} [opts.onDeadLetter]
 * @param {(err, info) => void} [opts.onPersistError]
 * @param {string|null} [opts.fallbackFile] Optional fallback file used if primary write fails.
 * @param {number} [opts.persistRetryMs] Interval for retrying failed disk persistence.
 */
function createAuditOutbox({
  file = null,
  fallbackFile = undefined,
  pgKey = undefined,
  deliver,
  onDeadLetter = () => {},
  onPersistError = () => {},
  log = console,
  maxAttempts = 12,
  baseDelayMs = 5 * 1000,
  maxDelayMs = 60 * 60 * 1000,
  flushIntervalMs = 15 * 1000,
  persistRetryMs = null,
  now = () => Date.now(),
} = {}) {
  if (typeof deliver !== 'function') throw new TypeError('createAuditOutbox requires a deliver function');

  const primarySpill = fallbackFile === undefined ? getSpillFile(file) : fallbackFile;
  const tempSpill = fallbackFile === null ? null : getSpillFile(file);
  const spillFiles = [primarySpill, tempSpill].filter((sf, idx, arr) => sf && arr.indexOf(sf) === idx);
  const spillFile = spillFiles[0] || null;
  const resolvedPgKey = pgKey === undefined
    ? (file ? `audit_outbox:${path.basename(file)}:${crypto.createHash('sha256').update(path.resolve(file)).digest('hex').slice(0, 8)}` : null)
    : pgKey;
  const isPgActive = () => Boolean(resolvedPgKey && pgStore && typeof pgStore.isPgEnabled === 'function' && pgStore.isPgEnabled());

  const loaded = readQueue(file, spillFiles, log);
  let entries = loaded.entries.map((e) => ({ ...e, persisted: true }));
  // Backlog from a previous process is due right away, so a restart drains it
  // instead of waiting out the old backoff.
  for (const e of entries) {
    if (e.status === 'pending') e.nextAttemptAt = now();
  }
  const live = new Map();     // id -> in-memory payload, used for the first attempt only
  const inFlight = new Set(); // ids currently being sent, so a flush never double-sends
  let flushing = null;
  let dirty = loaded.recoveredFromSpill;
  let lastPersistError = null;
  let lastSpillError = null;
  let lastPgError = null;
  let pgHasEntries = false;
  let pgPersisted = false;
  let allPersistenceFailed = false;
  let persistRetryTimer = null;
  let pgPersistChain = Promise.resolve();
  let stopped = false;
  const effectivePersistRetryMs = Math.max(25, Number(persistRetryMs) || Math.min(flushIntervalMs, 1000));

  const pgLoadPromise = isPgActive()
    ? (async () => {
      try {
        const pgData = await pgStore.readStore(resolvedPgKey, null);
        const pgEntries = pgData && Array.isArray(pgData.entries) ? pgData.entries : [];
        if (!pgEntries.length) return;
        pgHasEntries = true;
        const seen = new Set(entries.map((e) => e && e.id).filter(Boolean));
        let added = false;
        for (const entry of pgEntries) {
          if (entry && entry.id && !seen.has(entry.id)) {
            seen.add(entry.id);
            if (entry.status === 'pending') entry.nextAttemptAt = now();
            entries.push({ ...entry, persisted: true });
            added = true;
          }
        }
        if (added) {
          dirty = true;
          if (!stopped) persist();
        }
      } catch (err) {
        log.error('[audit-outbox] Failed to load recovery queue from PostgreSQL:', err.message);
      }
    })()
    : Promise.resolve();

  function schedulePgWrite({ clear = false } = {}) {
    if (!isPgActive()) return;
    pgPersistChain = pgPersistChain.then(async () => {
      await pgLoadPromise;
      if (clear) {
        if (!pgHasEntries) return;
        await pgStore.writeStore(resolvedPgKey, { version: 1, entries: [] });
        pgHasEntries = false;
        pgPersisted = false;
        lastPgError = null;
        return;
      }
      const snapshot = JSON.parse(JSON.stringify(entries));
      try {
        await pgStore.writeStore(resolvedPgKey, { version: 1, entries: snapshot });
        const persistedIds = new Set(snapshot.map((e) => e && e.id).filter(Boolean));
        for (const e of entries) {
          if (persistedIds.has(e.id)) e.persisted = true;
        }
        pgHasEntries = snapshot.length > 0;
        pgPersisted = true;
        lastPgError = null;
        allPersistenceFailed = false;
      } catch (pgErr) {
        pgPersisted = false;
        lastPgError = pgErr;
        allPersistenceFailed = true;
        log.error('[audit-outbox] Failed to persist queue to PostgreSQL fallback:', pgErr.message);
        try {
          onPersistError(lastPersistError || pgErr, {
            pendingCount: entries.length,
            file,
            spillFile,
            spillError: lastSpillError,
            pgError: pgErr,
            allPersistenceFailed: true,
          });
        } catch {}
      }
    }).catch(() => {});
  }

  function clearPersistRetryTimer() {
    if (persistRetryTimer) {
      clearTimeout(persistRetryTimer);
      persistRetryTimer = null;
    }
  }

  function schedulePersistRetry() {
    if (stopped || !file || !dirty || persistRetryTimer) return;
    persistRetryTimer = setTimeout(() => {
      persistRetryTimer = null;
      if (dirty && !stopped) persist();
    }, effectivePersistRetryMs);
    if (typeof persistRetryTimer.unref === 'function') persistRetryTimer.unref();
  }

  function removeSpillFile() {
    for (const sf of spillFiles) {
      try {
        if (fs.existsSync(sf)) fs.unlinkSync(sf);
      } catch {}
    }
  }

  function persist() {
    if (!file) {
      for (const e of entries) e.persisted = true;
      dirty = false;
      lastPersistError = null;
      lastSpillError = null;
      lastPgError = null;
      pgPersisted = false;
      allPersistenceFailed = false;
      return true;
    }
    try {
      writeQueue(file, entries);
      for (const e of entries) e.persisted = true;
      dirty = false;
      lastPersistError = null;
      lastSpillError = null;
      lastPgError = null;
      allPersistenceFailed = false;
      clearPersistRetryTimer();
      removeSpillFile();
      if (pgHasEntries) schedulePgWrite({ clear: true });
      return true;
    } catch (err) {
      dirty = true;
      lastPersistError = err;
      log.error('[audit-outbox] Failed to persist queue:', err.message);
      let spillSaved = false;
      let spillErr = null;
      for (const sf of spillFiles) {
        try {
          writeQueue(sf, entries);
          for (const e of entries) e.persisted = true;
          spillSaved = true;
          spillErr = null;
          break;
        } catch (sErr) {
          spillErr = sErr;
          log.error('[audit-outbox] Failed to persist recovery fallback queue:', sErr.message);
        }
      }
      lastSpillError = spillErr;
      const pgActive = !spillSaved && isPgActive();
      if (pgActive) {
        allPersistenceFailed = false;
        schedulePgWrite({ clear: false });
      } else {
        allPersistenceFailed = !spillSaved;
      }
      try {
        onPersistError(err, {
          pendingCount: entries.length,
          file,
          spillFile,
          spillError: spillErr,
          pgFallbackScheduled: pgActive,
          allPersistenceFailed,
        });
      } catch {}
      schedulePersistRetry();
      return false;
    }
  }

  // If entries were recovered from a spill file on startup, flush them back to primary file.
  if (dirty) {
    persist();
  }

  function retryDelay(attempts) {
    const exp = Math.min(maxDelayMs, baseDelayMs * 2 ** Math.max(0, attempts - 1));
    return Math.round(exp * (0.5 + Math.random() / 2)); // jitter: 50–100% of the backoff
  }

  async function attempt(entry) {
    if (entry.status !== 'pending' || inFlight.has(entry.id)) return;
    inFlight.add(entry.id);
    const payload = live.has(entry.id) ? live.get(entry.id) : entry.payload;
    live.delete(entry.id);
    try {
      await deliver(entry, payload);
      entries = entries.filter((e) => e.id !== entry.id);
      persist();
    } catch (err) {
      entry.lastError = String(err?.message || err).slice(0, 300);
      entry.lastAttemptAt = new Date(now()).toISOString();
      if (isDeferred(err)) {
        // Target not ready yet. Wait for the next flush without spending an attempt.
        entry.nextAttemptAt = now() + flushIntervalMs;
        if (dirty) persist();
      } else {
        entry.attempts += 1;
        if (isPermanent(err) || entry.attempts >= maxAttempts) {
          entry.status = 'dead';
          entry.deadAt = new Date(now()).toISOString();
          log.error(`[audit-outbox] Dead-lettered ${entry.channelKey} event ${entry.id} after ${entry.attempts} attempt(s): ${entry.lastError}`);
          persist();
          try { onDeadLetter({ ...entry }); } catch {}
        } else {
          entry.nextAttemptAt = now() + retryDelay(entry.attempts);
          persist();
        }
      }
    } finally {
      inFlight.delete(entry.id);
    }
  }

  /**
   * Persists the event, then attempts delivery immediately in the background.
   * Never throws and never rejects. If disk persistence fails, marks the queue
   * dirty, spills to the recovery file, and retries persistence automatically.
   */
  function enqueue(job, livePayload) {
    const entry = {
      id: crypto.randomUUID(),
      channelKey: job.channelKey,
      payload: JSON.parse(JSON.stringify(job.payload)), // plain, serializable copy
      status: 'pending',
      attempts: 0,
      nextAttemptAt: now(),
      createdAt: new Date(now()).toISOString(),
      persisted: false,
    };
    entries.push(entry);
    if (livePayload !== undefined) live.set(entry.id, livePayload);
    persist();
    if (entry.persisted) {
      attempt(entry).catch((err) => log.error('[audit-outbox] Unexpected attempt error:', err.message));
    } else if (isPgActive()) {
      pgPersistChain.then(() => {
        if (entry.persisted && !stopped) {
          return attempt(entry);
        }
      }).catch((err) => log.error('[audit-outbox] Unexpected attempt error:', err.message));
    }
    return entry.id;
  }

  /** Attempts every pending event that is due (or all pending when force=true), oldest first. */
  function flush({ force = false } = {}) {
    if (flushing) return flushing;
    flushing = (async () => {
      await pgLoadPromise;
      if (dirty) persist();
      await pgPersistChain;
      const due = entries.filter((e) => e.status === 'pending' && e.persisted !== false && (force || e.nextAttemptAt <= now()));
      for (const entry of due) await attempt(entry);
      if (dirty) persist();
      await pgPersistChain;
    })().finally(() => { flushing = null; });
    return flushing;
  }

  function stats() {
    let pending = 0;
    let dead = 0;
    for (const e of entries) {
      if (e.status === 'dead') dead += 1;
      else pending += 1;
    }
    return { pending, dead };
  }

  function persistStatus() {
    const unpersistedCount = entries.filter((e) => e.persisted === false).length;
    return {
      dirty,
      durablyQueued: unpersistedCount === 0 && !allPersistenceFailed,
      unpersistedCount,
      lastError: lastPersistError ? String(lastPersistError.message || lastPersistError) : null,
      lastSpillError: lastSpillError ? String(lastSpillError.message || lastSpillError) : null,
      lastPgError: lastPgError ? String(lastPgError.message || lastPgError) : null,
      pgPersisted,
      allPersistenceFailed,
    };
  }

  function deadLetters() {
    return entries.filter((e) => e.status === 'dead').map((e) => ({ ...e }));
  }

  /** Requeues every dead-lettered event with a fresh attempt budget. */
  function retryDeadLetters() {
    let count = 0;
    for (const e of entries) {
      if (e.status !== 'dead') continue;
      e.status = 'pending';
      e.attempts = 0;
      e.nextAttemptAt = now();
      delete e.deadAt;
      count += 1;
    }
    if (count || dirty) persist();
    return count;
  }

  const timer = setInterval(() => {
    flush().catch((err) => log.error('[audit-outbox] Flush failed:', err.message));
  }, flushIntervalMs);
  if (typeof timer.unref === 'function') timer.unref();

  // Drain any backlog left over from the previous process shortly after startup.
  if (entries.some((e) => e.status === 'pending')) {
    const boot = setTimeout(() => flush().catch(() => {}), Math.min(flushIntervalMs, 5000));
    if (typeof boot.unref === 'function') boot.unref();
  }

  return {
    enqueue,
    flush,
    ready: () => pgLoadPromise,
    persist: () => persist(),
    persistStatus,
    stats,
    deadLetters,
    retryDeadLetters,
    stop: () => {
      stopped = true;
      clearInterval(timer);
      clearPersistRetryTimer();
      if (dirty) persist();
      return pgPersistChain;
    },
  };
}

module.exports = { createAuditOutbox, DeferredDelivery, isDeferred, PERMANENT_DISCORD_CODES };
