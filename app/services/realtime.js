/**
 * SPY X SF — realtime client
 *
 * A small drop-in replacement for the Firebase Realtime Database API that the
 * original game used. It talks to our self-hosted Socket.IO server
 * (see /server/index.js) and supports the same handful of operations:
 *
 *   auth.signInAnonymously()
 *   database.ref(path).on('value', cb) / .off()
 *   database.ref(path).once('value')  -> snapshot { exists(), val() }
 *   database.ref(path).set(value) / .update(value) / .remove()
 *   database.ref(path).onDisconnect().update(value) / .cancel()
 *   databaseServerTimestamp
 */
import { io } from 'socket.io-client';

const UID_STORAGE_KEY = 'spyxsf.uid';
const REQUEST_TIMEOUT_MS = 15000;
// Must match SOCKET_PATH in server/index.js. `/api/server/socket.io` is served
// by the standalone Express server and by the Vercel Function at api/server.js.
const SOCKET_PATH = import.meta.env.VITE_SOCKET_PATH || '/api/server/socket.io';

const readStoredUid = () => {
  try {
    // sessionStorage keeps the uid stable across reloads while letting every
    // browser tab act as an independent player (handy for local testing).
    return window.sessionStorage.getItem(UID_STORAGE_KEY);
  } catch (err) {
    return null;
  }
};

const storeUid = (uid) => {
  try {
    window.sessionStorage.setItem(UID_STORAGE_KEY, uid);
  } catch (err) {
    // private mode / storage disabled — the session uid still works in memory
  }
};

let currentUid = readStoredUid();

const socket = io(import.meta.env.VITE_SERVER_URL || undefined, {
  path: SOCKET_PATH,
  // Must match the server: the endpoint has no trailing slash (see
  // server/index.js for why this matters behind Vercel rewrites).
  addTrailingSlash: false,
  autoConnect: false,
  auth: { uid: currentUid || undefined },
  reconnection: true,
  reconnectionAttempts: Infinity,
  reconnectionDelay: 500,
  reconnectionDelayMax: 5000,
  // WebSocket only: required by Vercel Functions and supported by every
  // modern browser; the standalone server accepts it through Socket.IO too.
  transports: ['websocket'],
});

const normalizePath = (rawPath) => {
  if (rawPath === undefined || rawPath === null) return '';
  return String(rawPath).split('/').filter(Boolean).join('/');
};

const encodeValue = (value) => (value === undefined ? null : value);

const makeSnapshot = (value) => {
  const val = value === undefined ? null : value;
  return {
    val: () => val,
    exists: () => val !== null && val !== undefined,
  };
};

/* ------------------------------- subscriptions ------------------------------ */

let subCounter = 0;
/** id -> { path, callback } */
const subscriptions = new Map();
/** path -> value (registered via onDisconnect) */
const disconnectOps = new Map();

const INFO_CONNECTED_PATH = '.info/connected';

const notifyInfoListeners = (connected) => {
  subscriptions.forEach((sub) => {
    if (sub.path === INFO_CONNECTED_PATH) {
      try {
        sub.callback(makeSnapshot(connected));
      } catch (err) {
        console.error('subscription callback error', err); // eslint-disable-line no-console
      }
    }
  });
};

const registerSubscription = (path, callback) => {
  const id = `s${(subCounter += 1)}`;
  subscriptions.set(id, { path, callback });

  if (path === INFO_CONNECTED_PATH) {
    if (socket.connected) {
      queueMicrotask(() => {
        if (subscriptions.has(id)) callback(makeSnapshot(true));
      });
    }
    return id;
  }

  if (socket.connected) {
    socket.emit('ref:on', { id, path });
  }
  // Otherwise the "connect" handler below will subscribe it.
  return id;
};

const unregisterSubscription = (id) => {
  const sub = subscriptions.get(id);
  subscriptions.delete(id);
  if (sub && sub.path !== INFO_CONNECTED_PATH && socket.connected) {
    socket.emit('ref:off', { id });
  }
};

socket.on('connect', () => {
  // Restore server subscriptions after a (re)connect.
  subscriptions.forEach((sub, id) => {
    if (sub.path !== INFO_CONNECTED_PATH) {
      socket.emit('ref:on', { id, path: sub.path });
    }
  });
  // Re-arm presence handlers; the server forgets them when the socket drops.
  disconnectOps.forEach((value, path) => {
    socket.emit('onDisconnect:update', { path, value });
  });
  notifyInfoListeners(true);
});

socket.on('disconnect', () => {
  notifyInfoListeners(false);
});

socket.on('ref:value', (message) => {
  if (!message || typeof message.id !== 'string') return;
  const sub = subscriptions.get(message.id);
  if (!sub) return;
  try {
    sub.callback(makeSnapshot(message.value));
  } catch (err) {
    console.error('subscription callback error', err); // eslint-disable-line no-console
  }
});

/* --------------------------------- requests -------------------------------- */

const request = (event, payload) => new Promise((resolve, reject) => {
  socket.timeout(REQUEST_TIMEOUT_MS).emit(event, payload, (timeoutErr, response) => {
    if (timeoutErr) {
      reject(new Error('request timed out'));
      return;
    }
    if (response && response.ok === false) {
      reject(new Error(response.error || 'request failed'));
      return;
    }
    resolve(response || { ok: true });
  });
});

/* ---------------------------------- auth ----------------------------------- */

let authPromise = null;

export const auth = {
  signInAnonymously: () => {
    if (authPromise) return authPromise;

    authPromise = new Promise((resolve, reject) => {
      const cleanup = () => {
        socket.off('session', onSession);
        socket.off('connect_error', onConnectError);
      };
      const onSession = ({ uid }) => {
        cleanup();
        currentUid = uid;
        storeUid(uid);
        socket.auth = { uid };
        resolve({ user: { uid } });
      };
      const onConnectError = (err) => {
        cleanup();
        authPromise = null;
        socket.disconnect();
        reject(err);
      };

      socket.on('session', onSession);
      socket.on('connect_error', onConnectError);
      socket.auth = { uid: currentUid || undefined };
      socket.connect();
    });

    return authPromise;
  },
};

/* --------------------------------- database -------------------------------- */

class OnDisconnect {
  constructor(path) {
    this.path = path;
  }

  update(value) {
    const encoded = encodeValue(value);
    disconnectOps.set(this.path, encoded);
    if (socket.connected) {
      socket.emit('onDisconnect:update', { path: this.path, value: encoded }, () => {});
    }
    return Promise.resolve();
  }

  cancel() {
    disconnectOps.delete(this.path);
    if (socket.connected) {
      socket.emit('onDisconnect:cancel', { path: this.path }, () => {});
    }
    return Promise.resolve();
  }
}

class Ref {
  constructor(rawPath) {
    this.path = normalizePath(rawPath);
    this.subscriptionIds = new Set();
  }

  on(event, callback) {
    if (event !== 'value') throw new Error(`Unsupported event: ${event}`);
    const id = registerSubscription(this.path, callback);
    this.subscriptionIds.add(id);
    return callback;
  }

  off() {
    this.subscriptionIds.forEach((id) => unregisterSubscription(id));
    this.subscriptionIds.clear();
  }

  once() {
    return new Promise((resolve) => {
      socket.timeout(REQUEST_TIMEOUT_MS).emit('ref:once', { path: this.path }, (timeoutErr, response) => {
        if (timeoutErr || !response || response.ok === false) {
          resolve(makeSnapshot(null));
          return;
        }
        resolve(makeSnapshot(response.value));
      });
    });
  }

  set(value) {
    return request('ref:set', { path: this.path, value: encodeValue(value) });
  }

  update(value) {
    return request('ref:update', { path: this.path, value: encodeValue(value) });
  }

  remove() {
    return request('ref:remove', { path: this.path });
  }

  onDisconnect() {
    return new OnDisconnect(this.path);
  }
}

export const database = {
  ref: (path) => new Ref(path),
};

/** Placeholder that the server replaces with its own timestamp (ms). */
export const databaseServerTimestamp = { '.sv': 'timestamp' };

export default database;
