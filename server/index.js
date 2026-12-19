/* eslint-disable no-console */
/* eslint-env node */
/**
 * SPY X SF — realtime game server
 *
 * A tiny self-hosted replacement for the Firebase Realtime Database that the
 * original Spyfall project used. It keeps a JSON tree in memory, exposes it to
 * the browser through Socket.IO and serves the built frontend.
 *
 * Storage modes:
 *   - standalone (local / Docker / Render): in-memory tree, optionally mirrored
 *     to server/data/db.json so a restart does not always wipe active rooms.
 *   - Vercel: the tree lives in a private Vercel Blob (`server/blobStore.js`)
 *     because Vercel Functions may run several isolated instances at once.
 *     Each instance keeps a local cache, writes with ETag-checked conditional
 *     puts, and polls the blob while it has connected sockets so changes made
 *     on other instances reach its subscribers.
 */
const fs = require('fs');
const path = require('path');
const http = require('http');
const crypto = require('crypto');
const express = require('express');
const { Server } = require('socket.io');
const blobStore = require('./blobStore');

const PORT = Number(process.env.PORT) || 3000;
const ROOT_DIR = path.join(__dirname, '..');
const DIST_DIR = path.join(ROOT_DIR, 'dist');
const DATA_DIR = path.join(__dirname, 'data');
const DATA_FILE = path.join(DATA_DIR, 'db.json');
// The same path works for the standalone server and for the Vercel Function at
// `api/server.js` (Vercel routes `/api/server/*` to that function).
const SOCKET_PATH = process.env.SOCKET_IO_PATH || '/api/server/socket.io';

const SHARED_ENABLED = blobStore.isConfigured();
// On Vercel the filesystem is ephemeral and read-only, so db.json is only used
// by the standalone server.
const PERSISTENCE_ENABLED = !SHARED_ENABLED && !process.env.VERCEL && process.env.SPY_X_SF_PERSIST !== 'false';

// Shared-state tuning (overridable for tests).
const SHARED_READ_FRESH_MS = Math.max(0, Number(process.env.SPY_X_SF_READ_FRESH_MS) || 400);
const SHARED_POLL_INTERVAL_MS = Math.max(100, Number(process.env.SPY_X_SF_POLL_INTERVAL_MS) || 1000);
const SHARED_BACKOFF_MS = Math.max(500, Number(process.env.SPY_X_SF_STORAGE_BACKOFF_MS) || 60000);
const SHARED_BACKOFF_INITIAL_MS = Math.min(
  SHARED_BACKOFF_MS,
  Math.max(500, Number(process.env.SPY_X_SF_STORAGE_BACKOFF_INITIAL_MS) || 1500),
);
const SHARED_MAX_RETRIES = 8;

const ROOM_TTL_MS = 12 * 60 * 60 * 1000; // rooms idle for 12h are removed
const EXPORT_TTL_MS = 24 * 60 * 60 * 1000; // location exports live for 24h
const MAX_VALUE_BYTES = 512 * 1024;
const MAX_PATH_LENGTH = 200;
const PRESENCE_PATHS = new Set(['.info/connected']);

/* -------------------------------------------------------------------------- */
/*                              in-memory database                            */
/* -------------------------------------------------------------------------- */

let db = {};

const isObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);

const clone = (v) => (v === undefined ? null : structuredClone(v));

/** Normalise and validate a database path. Throws on unsafe paths. */
const normalizePath = (rawPath) => {
  if (rawPath === undefined || rawPath === null) return '';
  const raw = String(rawPath);
  if (raw.length > MAX_PATH_LENGTH) throw new Error('Path too long');
  const segments = raw.split('/').filter(Boolean);
  for (const segment of segments) {
    if (segment === '__proto__' || segment === 'prototype' || segment === 'constructor' || segment.includes('\0')) {
      throw new Error('Invalid path');
    }
  }
  return segments.join('/');
};

const partsOf = (p) => (p === '' ? [] : p.split('/'));

const getAt = (state, p) => {
  let node = state;
  for (const part of partsOf(p)) {
    if (node === null || typeof node !== 'object' || !Object.prototype.hasOwnProperty.call(node, part)) {
      return undefined;
    }
    node = node[part];
  }
  return node;
};

const pruneEmptyParents = (state, parts) => {
  // never remove the root
  for (let i = parts.length - 1; i > 0; i -= 1) {
    const parentPath = parts.slice(0, i).join('/');
    const key = parts[i];
    const parent = getAt(state, parentPath);
    if (!isObject(parent)) return;
    if (!Object.prototype.hasOwnProperty.call(parent, key)) continue;
    const child = parent[key];
    if (isObject(child) && Object.keys(child).length === 0) {
      delete parent[key];
    } else {
      return;
    }
  }
};

const setAt = (state, p, rawValue) => {
  const value = resolveSentinels(rawValue);
  const parts = partsOf(p);
  if (parts.length === 0) {
    if (!isObject(state)) return;
    for (const key of Object.keys(state)) delete state[key];
    if (isObject(value)) Object.assign(state, value);
    return;
  }
  let node = state;
  for (let i = 0; i < parts.length - 1; i += 1) {
    const part = parts[i];
    if (!isObject(node[part])) node[part] = {};
    node = node[part];
  }
  const last = parts[parts.length - 1];
  if (value === null || value === undefined) {
    delete node[last];
    pruneEmptyParents(state, parts);
  } else {
    node[last] = value;
  }
};

/** Firebase-style update(): merge the given object into the value at path. */
const updateAt = (state, p, rawValue) => {
  const value = resolveSentinels(rawValue);
  if (!isObject(value)) {
    setAt(state, p, value);
    return;
  }
  const current = getAt(state, p);
  if (p === '') {
    for (const key of Object.keys(value)) {
      if (value[key] === null || value[key] === undefined) delete state[key];
      else state[key] = value[key];
    }
    return;
  }
  // make sure the path exists before merging children
  if (!isObject(current)) setAt(state, p, {});
  const node = getAt(state, p);
  const touched = partsOf(p);
  for (const key of Object.keys(value)) {
    const childValue = value[key];
    if (childValue === null || childValue === undefined) {
      delete node[key];
    } else {
      node[key] = childValue;
    }
  }
  pruneEmptyParents(state, touched);
  // if merge emptied the node itself, prune it too
  const nodeAfter = getAt(state, p);
  if (isObject(nodeAfter) && Object.keys(nodeAfter).length === 0) pruneEmptyParents(state, partsOf(p));
};

const removeAt = (state, p) => setAt(state, p, null);

function resolveSentinels(value, seen = new WeakSet()) {
  if (value === undefined) return null;
  if (value === null || typeof value !== 'object') return value;
  if (Array.isArray(value)) return value.map((item) => resolveSentinels(item, seen));
  if (value['.sv'] === 'timestamp') return Date.now();
  if (seen.has(value)) throw new Error('Circular value');
  seen.add(value);
  const out = {};
  for (const key of Object.keys(value)) {
    if (key === '__proto__' || key === 'prototype' || key === 'constructor') continue;
    out[key] = resolveSentinels(value[key], seen);
  }
  return out;
}

const byteSize = (value) => {
  try {
    return Buffer.byteLength(JSON.stringify(value) ?? '');
  } catch (e) {
    return Infinity;
  }
};

/* -------------------------------------------------------------------------- */
/*                       persistence (best effort, optional)                  */
/* -------------------------------------------------------------------------- */

let saveTimer = null;
const persist = () => {
  if (!PERSISTENCE_ENABLED) return;
  if (saveTimer) return;
  saveTimer = setTimeout(() => {
    saveTimer = null;
    try {
      fs.mkdirSync(DATA_DIR, { recursive: true });
      fs.writeFileSync(DATA_FILE, JSON.stringify(db));
    } catch (err) {
      // Persistence is a nice-to-have; never let it break the game.
      console.error('Failed to persist database:', err.message);
    }
  }, 400);
  if (saveTimer.unref) saveTimer.unref();
};

const loadPersisted = () => {
  if (!PERSISTENCE_ENABLED) return;
  try {
    if (!fs.existsSync(DATA_FILE)) return;
    const parsed = JSON.parse(fs.readFileSync(DATA_FILE, 'utf8'));
    if (isObject(parsed)) db = parsed;
  } catch (err) {
    console.error('Failed to load persisted database:', err.message);
  }
};

/* -------------------------------------------------------------------------- */
/*                                 translations                               */
/* -------------------------------------------------------------------------- */

const buildTranslations = () => {
  const candidates = [path.join(DIST_DIR, 'i18n'), path.join(ROOT_DIR, 'public', 'i18n')];
  const dir = candidates.find((candidate) => fs.existsSync(candidate));
  const result = {};
  if (!dir) {
    // Serverless bundles may not ship the public folder; use the pre-generated map.
    try {
      return require('./translations.json');
    } catch (err) {
      return result;
    }
  }

  const read = (file) => {
    try {
      return JSON.parse(fs.readFileSync(path.join(dir, file), 'utf8'));
    } catch (e) {
      return null;
    }
  };

  const source = read('en-US.json') || {};
  const sourceKeys = Object.keys(source);
  const files = fs.readdirSync(dir).filter((file) => file.endsWith('.json')).sort();

  files.forEach((file) => {
    const lang = file.replace(/\.json$/, '');
    const data = read(file);
    if (!isObject(data)) return;
    const filled = sourceKeys.filter((key) => typeof data[key] === 'string' && data[key].trim() !== '').length;
    result[lang] = sourceKeys.length ? Math.round((filled / sourceKeys.length) * 100) : 0;
  });

  return result;
};

/* -------------------------------------------------------------------------- */
/*                             shared Blob state                             */
/* -------------------------------------------------------------------------- */

let sharedEtag = null;
let sharedLastSyncAt = 0;
let sharedBackoffUntil = 0;
let sharedFailureStreak = 0;
let sharedLastError = null;
let sharedEverSynced = false;
let pollTimer = null;
let pollSyncQueued = false;

/** Serialises shared-state work (syncs, polling, mutations) inside this instance. */
let opChain = Promise.resolve();
const withLock = (fn) => {
  const run = opChain.then(fn, fn);
  opChain = run.then(() => undefined, () => undefined);
  return run;
};

const sharedUsable = () => SHARED_ENABLED && Date.now() >= sharedBackoffUntil;

const markSharedFailure = (err, context) => {
  // Retry quickly at first so a single Blob hiccup does not leave instances
  // out of sync for long; exponential backoff protects against a store that is
  // really down (e.g. quota exhausted) up to SHARED_BACKOFF_MS.
  const delay = Math.min(SHARED_BACKOFF_MS, SHARED_BACKOFF_INITIAL_MS * (2 ** Math.min(sharedFailureStreak, 10)));
  sharedFailureStreak += 1;
  sharedBackoffUntil = Date.now() + delay;
  sharedLastError = { message: err && err.message ? err.message : String(err), at: new Date().toISOString() };
  if (sharedFailureStreak === 1) {
    console.error(`[spy-x-sf] Shared state ${context} failed; retrying in ${(delay / 1000).toFixed(1)}s (local fallback in the meantime):`, sharedLastError.message);
  }
};

const markSharedSuccess = () => {
  sharedBackoffUntil = 0;
  sharedFailureStreak = 0;
  sharedLastError = null;
};

/** Swap in a state tree loaded from the Blob and tell local subscribers about remote changes. */
const adoptSharedState = (data, etag) => {
  const prev = db;
  const previousEtag = sharedEtag;
  data.translations = buildTranslations();
  db = data;
  sharedEtag = etag;
  sharedLastSyncAt = Date.now();
  sharedEverSynced = true;
  markSharedSuccess();
  if (previousEtag !== etag) notifyChanged(prev, db);
};

/** Must be called while holding the lock. Returns true when new state was loaded. */
const syncSharedLocked = async ({ force = false, freshMs = 0 } = {}) => {
  if (!sharedUsable()) return false;
  if (!force && sharedEtag && Date.now() - sharedLastSyncAt < freshMs) return false;
  try {
    const res = await blobStore.load({ ifNoneMatch: sharedEtag || undefined });
    if (res.status === 'unchanged') {
      sharedLastSyncAt = Date.now();
      sharedEverSynced = true;
      markSharedSuccess();
      return false;
    }
    if (res.status === 'changed') {
      if (!isObject(res.data)) throw new Error('Shared state is not an object');
      adoptSharedState(res.data, res.etag);
      return true;
    }
    // Blob does not exist yet: seed it with the base tree. allowOverwrite:false
    // makes a concurrent first boot lose the race cleanly instead of clobbering.
    const seed = { ...db, translations: buildTranslations() };
    let etag;
    try {
      etag = await blobStore.save(seed, null, { allowOverwrite: false });
    } catch (err) {
      const retry = await blobStore.load({});
      if (retry.status === 'changed') {
        if (!isObject(retry.data)) throw new Error('Shared state is not an object');
        adoptSharedState(retry.data, retry.etag);
        return true;
      }
      throw err;
    }
    adoptSharedState(seed, etag);
    return true;
  } catch (err) {
    markSharedFailure(err, 'sync');
    return false;
  }
};

const syncShared = (options) => withLock(() => syncSharedLocked(options));

/**
 * Apply `apply(state)` (which returns the paths it changed) to the shared tree.
 * Must be called while holding the lock. Falls back to local-only state when
 * the Blob store is unavailable so a game in progress never freezes.
 */
const mutateSharedLocked = async (apply) => {
  if (!sharedUsable()) {
    const paths = apply(db) || [];
    paths.forEach((p) => notify(p));
    persist();
    return;
  }

  let storageDown = false;
  for (let attempt = 0; attempt < SHARED_MAX_RETRIES; attempt += 1) {
    if (!sharedEtag) {
      await syncSharedLocked({ force: true });
      if (!sharedUsable()) {
        storageDown = true;
        break;
      }
      if (!sharedEtag) continue;
    }

    const working = structuredClone(db);
    const paths = apply(working) || [];
    if (paths.length === 0) return; // nothing to write (e.g. cleanup found nothing)

    try {
      // eslint-disable-next-line no-await-in-loop
      const etag = await blobStore.save(working, sharedEtag);
      db = working;
      sharedEtag = etag;
      sharedLastSyncAt = Date.now();
      sharedEverSynced = true;
      markSharedSuccess();
      paths.forEach((p) => notify(p));
      return;
    } catch (err) {
      if (blobStore.isPreconditionError(err)) {
        // Another instance wrote first: reload the latest tree and re-apply.
        // eslint-disable-next-line no-await-in-loop
        await syncSharedLocked({ force: true });
        if (!sharedUsable()) {
          storageDown = true;
          break;
        }
        continue;
      }
      markSharedFailure(err, 'write');
      storageDown = true;
      break;
    }
  }

  if (!storageDown) {
    throw new Error('Room state is busy, please try again');
  }

  // Storage failed: keep the game responsive on this instance.
  const paths = apply(db) || [];
  paths.forEach((p) => notify(p));
  persist();
};

/** Run a mutation against the right storage backend. `apply(state)` returns changed paths. */
const runMutation = (apply) => {
  if (!SHARED_ENABLED) {
    const paths = apply(db) || [];
    paths.forEach((p) => notify(p));
    persist();
    return Promise.resolve();
  }
  return withLock(() => mutateSharedLocked(apply));
};

const stopPolling = () => {
  if (pollTimer) {
    clearInterval(pollTimer);
    pollTimer = null;
  }
};

const ensurePolling = () => {
  if (!SHARED_ENABLED || pollTimer) return;
  pollTimer = setInterval(() => {
    if (io.sockets.sockets.size === 0) {
      stopPolling();
      return;
    }
    if (!sharedUsable() || pollSyncQueued) return;
    pollSyncQueued = true;
    syncShared({ freshMs: 0 })
      .catch(() => {})
      .finally(() => { pollSyncQueued = false; });
  }, SHARED_POLL_INTERVAL_MS);
  if (pollTimer.unref) pollTimer.unref();
};

/* -------------------------------------------------------------------------- */
/*                                    http                                    */
/* -------------------------------------------------------------------------- */

const app = express();
app.disable('x-powered-by');

app.use((req, res, next) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
  res.setHeader('X-Frame-Options', 'SAMEORIGIN');
  next();
});

app.get('/healthz', (req, res) => {
  const payload = {
    ok: true,
    rooms: Object.keys(db.roomsData || {}).length,
    uptime: process.uptime(),
    mode: SHARED_ENABLED ? 'vercel-blob' : (PERSISTENCE_ENABLED ? 'standalone' : 'memory'),
  };
  if (SHARED_ENABLED) {
    payload.storage = {
      synced: sharedEverSynced,
      degraded: !sharedUsable(),
      lastError: sharedLastError,
    };
  }
  res.json(payload);
});

if (fs.existsSync(DIST_DIR)) {
  app.use(express.static(DIST_DIR, { index: false, maxAge: '1h' }));
}

// SPA fallback: every other GET request returns the app shell.
app.get('*', (req, res) => {
  const indexFile = path.join(DIST_DIR, 'index.html');
  if (!fs.existsSync(indexFile)) {
    res.status(503).type('text/plain').send('SPY X SF server is running, but the frontend has not been built yet. Run "npm run build" first.');
    return;
  }
  res.setHeader('Cache-Control', 'no-cache');
  res.sendFile(indexFile);
});

/* -------------------------------------------------------------------------- */
/*                                  socket.io                                 */
/* -------------------------------------------------------------------------- */

const server = http.createServer(app);
const io = new Server(server, {
  path: SOCKET_PATH,
  // Engine.IO appends a trailing slash to the endpoint by default. Vercel's
  // rewrite layer does not match paths ending in `/` under `/api/server/:path*`,
  // so both server and client talk to `/api/server/socket.io` instead.
  addTrailingSlash: false,
  maxHttpBufferSize: 1e6,
  cors: { origin: true, credentials: true },
});

const isValidUid = (uid) => typeof uid === 'string' && /^[A-Za-z0-9_-]{8,64}$/.test(uid);
const newUid = () => crypto.randomBytes(12).toString('hex');

const isPrefix = (prefix, fullPath) => prefix === '' || fullPath === prefix || fullPath.startsWith(`${prefix}/`);

const snapshotValue = (p) => clone(getAt(db, p));

/** Tell every subscriber whose path overlaps `changedPath` about the change. */
const notify = (changedPath) => {
  for (const socket of io.sockets.sockets.values()) {
    for (const [id, subscription] of socket.data.subs) {
      if (PRESENCE_PATHS.has(subscription.path)) continue; // client-side only
      if (isPrefix(subscription.path, changedPath) || isPrefix(changedPath, subscription.path)) {
        socket.emit('ref:value', { id, value: snapshotValue(subscription.path) });
      }
    }
  }
};

/** Notify local subscribers about whichever top-level containers differ. */
const notifyChanged = (prev, next) => {
  const keys = new Set([...Object.keys(prev || {}), ...Object.keys(next || {})]);
  for (const key of keys) {
    if (JSON.stringify(prev ? prev[key] : undefined) !== JSON.stringify(next ? next[key] : undefined)) {
      notify(key);
    }
  }
};

const safeAck = (ack, payload) => {
  if (typeof ack === 'function') ack(payload);
};

const guarded = (handler) => async (payload, ack) => {
  try {
    const result = await handler(payload || {});
    safeAck(ack, { ok: true, ...(result || {}) });
  } catch (err) {
    safeAck(ack, { ok: false, error: err.message || 'Request failed' });
  }
};

const assertValueSize = (value) => {
  if (byteSize(value) > MAX_VALUE_BYTES) throw new Error('Value too large');
};

io.on('connection', (socket) => {
  const requestedUid = socket.handshake.auth && socket.handshake.auth.uid;
  const uid = isValidUid(requestedUid) ? requestedUid : newUid();

  socket.data.uid = uid;
  socket.data.subs = new Map();
  socket.data.disconnectOps = new Map();
  socket.emit('session', { uid });
  if (SHARED_ENABLED) ensurePolling();

  const parsePath = (rawPath) => normalizePath(rawPath);

  socket.on('ref:on', guarded(async ({ id, path }) => {
    if (typeof id !== 'string' || id.length > 64) throw new Error('Invalid subscription id');
    const p = parsePath(path);
    socket.data.subs.set(id, { path: p });
    if (SHARED_ENABLED) await syncShared({ freshMs: SHARED_READ_FRESH_MS });
    if (socket.connected) socket.emit('ref:value', { id, value: snapshotValue(p) });
  }));

  socket.on('ref:off', guarded(({ id }) => {
    if (typeof id === 'string') socket.data.subs.delete(id);
  }));

  socket.on('ref:once', async (payload, ack) => {
    if (typeof ack !== 'function') return;
    try {
      const p = parsePath((payload || {}).path);
      if (SHARED_ENABLED) await syncShared({ freshMs: SHARED_READ_FRESH_MS });
      ack({ ok: true, value: snapshotValue(p) });
    } catch (err) {
      ack({ ok: false, error: err.message, value: null });
    }
  });

  socket.on('ref:set', guarded(async ({ path, value }) => {
    const p = parsePath(path);
    assertValueSize(value);
    await runMutation((state) => {
      setAt(state, p, value);
      return [p];
    });
  }));

  socket.on('ref:update', guarded(async ({ path, value }) => {
    const p = parsePath(path);
    if (!isObject(value)) throw new Error('Update value must be an object');
    assertValueSize(value);
    await runMutation((state) => {
      updateAt(state, p, value);
      return [p];
    });
  }));

  socket.on('ref:remove', guarded(async ({ path }) => {
    const p = parsePath(path);
    if (p === '') throw new Error('Cannot remove the database root');
    await runMutation((state) => {
      removeAt(state, p);
      return [p];
    });
  }));

  socket.on('onDisconnect:update', guarded(({ path, value }) => {
    const p = parsePath(path);
    if (PRESENCE_PATHS.has(p)) return;
    if (!isObject(value)) throw new Error('Update value must be an object');
    assertValueSize(value);
    socket.data.disconnectOps.set(p, value);
  }));

  socket.on('onDisconnect:cancel', guarded(({ path }) => {
    socket.data.disconnectOps.delete(parsePath(path));
  }));

  socket.on('disconnect', () => {
    // Apply any onDisconnect handlers (these mark hosts / remote players offline)
    // in one batched write.
    const ops = Array.from(socket.data.disconnectOps.entries());
    socket.data.disconnectOps.clear();
    socket.data.subs.clear();
    if (ops.length > 0) {
      runMutation((state) => {
        const paths = [];
        for (const [p, value] of ops) {
          try {
            const current = getAt(state, p);
            // Presence fencing: skip an offline update sent by an old socket
            // when the same host/player already reconnected with a newer
            // presence session on this or another server instance.
            if (
              isObject(value)
              && typeof value.presenceId === 'string'
              && isObject(current)
              && typeof current.presenceId === 'string'
              && current.presenceId !== value.presenceId
            ) {
              continue; // eslint-disable-line no-continue
            }
            updateAt(state, p, value);
            paths.push(p);
          } catch (err) {
            console.error('onDisconnect error:', err.message);
          }
        }
        return paths;
      }).catch((err) => {
        console.error('onDisconnect update failed:', err.message);
      });
    }
    if (io.sockets.sockets.size === 0) stopPolling();
  });
});

/* -------------------------------------------------------------------------- */
/*                               housekeeping                                 */
/* -------------------------------------------------------------------------- */

const roomKeys = (roomId) => [
  `rooms/${roomId}`,
  `roomsData/${roomId}`,
  `roomsLocations/${roomId}`,
  `roomsRemotePlayers/${roomId}`,
];

/** Mutates `state` in place, removing expired rooms/exports, and returns changed paths. */
const applyCleanup = (state) => {
  const now = Date.now();
  const paths = [];

  const roomsData = state.roomsData || {};
  for (const [roomId, room] of Object.entries(roomsData)) {
    if (!isObject(room)) continue;
    const lastActivity = Math.max(Number(room.updatedAt) || 0, Number(room.lastOnline) || 0, Number(room.createdAt) || 0);
    if (room.online !== true && now - lastActivity > ROOM_TTL_MS) {
      for (const key of roomKeys(roomId)) {
        removeAt(state, key);
        paths.push(key);
      }
    }
  }

  // orphaned rooms without roomsData (e.g. crashed deletion)
  for (const container of ['rooms', 'roomsLocations', 'roomsRemotePlayers']) {
    const entries = state[container] || {};
    for (const roomId of Object.keys(entries)) {
      if (!roomsData[roomId]) {
        removeAt(state, `${container}/${roomId}`);
        paths.push(`${container}/${roomId}`);
      }
    }
  }

  const exportsData = state.exports || {};
  for (const [exportId, item] of Object.entries(exportsData)) {
    const createdAt = Number(item && item.createdAt) || 0;
    if (now - createdAt > EXPORT_TTL_MS) {
      removeAt(state, `exports/${exportId}`);
      paths.push(`exports/${exportId}`);
    }
  }

  return paths;
};

const cleanup = () => {
  if (SHARED_ENABLED && !sharedUsable()) return;
  runMutation(applyCleanup).catch((err) => {
    console.error('Cleanup failed:', err.message);
  });
};

/* -------------------------------------------------------------------------- */
/*                                   startup                                  */
/* -------------------------------------------------------------------------- */

if (!SHARED_ENABLED) {
  // Standalone / persistent mode: restore the mirror and reset presence flags.
  loadPersisted();
  for (const [roomId, room] of Object.entries(db.roomsData || {})) {
    if (isObject(room) && room.online === true) {
      room.online = false;
    }
    const players = (db.roomsRemotePlayers || {})[roomId];
    if (isObject(players)) {
      for (const player of Object.values(players)) {
        if (isObject(player) && player.online === true) player.online = false;
      }
    }
  }
}

// Locale progress is generated from the files shipped with the app.
db.translations = buildTranslations();

if (!SHARED_ENABLED) cleanup();
const cleanupTimer = setInterval(cleanup, 10 * 60 * 1000);
if (cleanupTimer.unref) cleanupTimer.unref();

const startStandalone = () => {
  server.listen(PORT, () => {
    console.log(`SPY X SF server listening on http://localhost:${PORT}`);
    console.log(`Socket.IO endpoint: ${SOCKET_PATH}`);
    console.log(`Storage mode: ${SHARED_ENABLED ? 'vercel-blob' : (PERSISTENCE_ENABLED ? 'standalone' : 'memory')}`);
    if (!fs.existsSync(DIST_DIR)) {
      console.log('Tip: run "npm run build" (or use "npm run dev" + "npm run dev-server" for development).');
    }
  });
};

// When this file is imported by a serverless entrypoint (api/server.js), the
// platform owns the listening socket and imports `server` directly.
if (require.main === module) {
  startStandalone();
}

module.exports = { server, app, io, startStandalone, SOCKET_PATH };
