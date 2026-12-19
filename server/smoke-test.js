/* eslint-disable no-console */
/* eslint-env node */
const { io } = require('socket.io-client');

const URL = process.env.GAME_URL || `http://localhost:${process.env.PORT || 3000}`;
// Optional second endpoint: used to simulate two isolated server instances
// (e.g. two Vercel Functions) that must share state through the Blob store.
const ALT_URL = process.env.GAME_URL_ALT || URL;
const SOCKET_PATH = process.env.SOCKET_IO_PATH || '/api/server/socket.io';
const TS = { '.sv': 'timestamp' };
// Cross-instance updates are delivered by polling, so tests that use ALT_URL
// wait a little longer after writes.
const PROPAGATION_WAIT_MS = Number(process.env.PROPAGATION_WAIT_MS) || 0;
const wait = (ms) => new Promise((r) => setTimeout(r, Math.max(ms, PROPAGATION_WAIT_MS)));

const assert = (cond, msg) => {
  if (!cond) throw new Error(`ASSERT FAILED: ${msg}`);
  console.log(`ok - ${msg}`);
};

const connect = (uid, url = URL) => new Promise((resolve, reject) => {
  const socket = io(url, {
    path: SOCKET_PATH,
    addTrailingSlash: false,
    auth: { uid },
    transports: ['websocket'],
  });
  const timer = setTimeout(() => reject(new Error('connect timeout')), 5000);
  socket.once('session', ({ uid: assigned }) => {
    clearTimeout(timer);
    resolve({ socket, uid: assigned });
  });
  socket.once('connect_error', reject);
});

const request = (socket, event, payload) => new Promise((resolve, reject) => {
  socket.timeout(5000).emit(event, payload, (err, res) => {
    if (err) return reject(new Error(`timeout ${event}`));
    if (res && res.ok === false) return reject(new Error(res.error));
    return resolve(res);
  });
});

// Mini client-side database, mirroring app/services/realtime.js semantics.
const makeDb = (socket) => {
  let counter = 0;
  const subs = new Map();
  const offs = new Map();
  socket.on('ref:value', ({ id, value }) => {
    const sub = subs.get(id);
    if (sub) sub.cb(value);
  });
  socket.on('connect', () => {
    subs.forEach((sub, id) => socket.emit('ref:on', { id, path: sub.path }));
    offs.forEach((value, path) => socket.emit('onDisconnect:update', { path, value }));
  });
  const normalize = (path) => String(path || '').split('/').filter(Boolean).join('/');
  return {
    on(path, cb) {
      const id = `s${(counter += 1)}`;
      const p = normalize(path);
      subs.set(id, { path: p, cb });
      socket.emit('ref:on', { id, path: p });
      return id;
    },
    off(id) {
      subs.delete(id);
      socket.emit('ref:off', { id });
    },
    once(path) {
      return new Promise((resolve, reject) => {
        socket.timeout(5000).emit('ref:once', { path: normalize(path) }, (err, res) => {
          if (err) return reject(new Error('once timeout'));
          const val = res.value === undefined ? null : res.value;
          return resolve({ val: () => val, exists: () => val !== null });
        });
      });
    },
    set(path, value) { return request(socket, 'ref:set', { path: normalize(path), value }); },
    update(path, value) { return request(socket, 'ref:update', { path: normalize(path), value }); },
    remove(path) { return request(socket, 'ref:remove', { path: normalize(path) }); },
    onDisconnectUpdate(path, value) {
      const p = normalize(path);
      offs.set(p, value);
      socket.emit('onDisconnect:update', { path: p, value });
    },
    onDisconnectCancel(path) {
      const p = normalize(path);
      offs.delete(p);
      socket.emit('onDisconnect:cancel', { path: p });
    },
  };
};

(async () => {
  const ROOM = 'T3ST1';
  const host = await connect('host-uid-00000001');
  const hdb = makeDb(host.socket);
  assert(host.uid === 'host-uid-00000001', 'server keeps requested uid');

  // translations seeded by server
  const tr = await hdb.once('translations');
  assert(tr.exists() && tr.val()['th-TH'] > 50 && tr.val()['en-US'] === 100, 'translations progress is generated');

  // Host creates a room: resetGame(true) -> saveGame()
  await hdb.update(`roomsData/${ROOM}`, {
    roomId: ROOM,
    players: [{ name: 'P1' }, { name: 'P2' }, { name: 'P3' }],
    time: 480,
    spyCount: 1,
    selectedLocations: { airplane: true },
    customLocations: {},
    state: 'new',
    playersRoles: {},
    location: '',
    prevLocation: '',
    spies: [],
    timerRunning: false,
    owner: host.uid,
    createdAt: TS,
    updatedAt: TS,
  });
  await hdb.set(`roomsLocations/${ROOM}`, { airplane: 'airplane' });
  const saved = (await hdb.once(`roomsData/${ROOM}`)).val();
  assert(saved.owner === host.uid && typeof saved.createdAt === 'number' && saved.createdAt > 1e12, 'timestamp sentinel resolved to server time');
  assert(saved.players.length === 3 && saved.time === 480, 'room config saved');

  // Host presence (GameManager usePresence)
  const hostOnlineSeen = [];
  hdb.on(`roomsData/${ROOM}`, (v) => hostOnlineSeen.push(v && v.online));
  hdb.onDisconnectUpdate(`roomsData/${ROOM}`, { online: false, lastOnline: TS });
  await hdb.update(`roomsData/${ROOM}`, { online: true, lastOnline: TS });
  await wait(50);
  assert(hostOnlineSeen[hostOnlineSeen.length - 1] === true, 'host presence online=true');

  // Remote player joins
  const remote = await connect('remote-uid-000001', ALT_URL);
  const rdb = makeDb(remote.socket);
  const onlineSnap = await rdb.once(`roomsData/${ROOM}/online`);
  assert(onlineSnap.exists() && onlineSnap.val() === true, 'remote sees host room is online before joining');
  const missingSnap = await rdb.once('roomsData/NOPE1/online');
  assert(!missingSnap.exists(), 'missing room reports not existing');

  await rdb.update(`roomsRemotePlayers/${ROOM}/${remote.uid}`, {
    createdAt: TS, updatedAt: TS, name: 'Alice',
  });
  // Remote presence
  rdb.onDisconnectUpdate(`roomsRemotePlayers/${ROOM}/${remote.uid}`, { online: false, lastOnline: TS });
  await rdb.update(`roomsRemotePlayers/${ROOM}/${remote.uid}`, { online: true, lastOnline: TS });

  // Host subscribes to remote players (Game.jsx)
  let hostRemoteSeen = null;
  hdb.on(`roomsRemotePlayers/${ROOM}`, (v) => { hostRemoteSeen = v; });
  await wait(100);
  assert(hostRemoteSeen && hostRemoteSeen[remote.uid] && hostRemoteSeen[remote.uid].name === 'Alice' && hostRemoteSeen[remote.uid].online === true, 'host sees joined remote player online');

  // Remote subscribes to room data + locations (RoomClient)
  let remoteRoomSeen = null;
  let remoteLocationsSeen = null;
  rdb.on(`roomsData/${ROOM}`, (v) => { remoteRoomSeen = v; });
  rdb.on(`roomsLocations/${ROOM}`, (v) => { remoteLocationsSeen = v; });
  await wait(80);
  assert(remoteRoomSeen && remoteRoomSeen.state === 'new', 'remote receives initial room state');
  assert(remoteLocationsSeen && remoteLocationsSeen.airplane === 'airplane', 'remote receives room locations');

  // Host starts game (GameManager -> updateGame)
  await hdb.update(`roomsData/${ROOM}`, {
    matchId: 'match-1', state: 'STARTED', location: 'airplane',
    playersRoles: { [remote.uid]: 'spy' }, spies: ['Alice'], time: 480,
    showCountdown: true, hideSpyCount: false, allSpies: false, online: true,
    owner: host.uid, updatedAt: TS,
  });
  await wait(100);
  assert(remoteRoomSeen.state === 'STARTED' && remoteRoomSeen.playersRoles[remote.uid] === 'spy' && remoteRoomSeen.spies[0] === 'Alice', 'remote receives started game + own role');

  // Host updates timer state
  await hdb.update(`roomsData/${ROOM}`, { timerRunning: true, showCountdown: false });
  await wait(80);
  assert(remoteRoomSeen.timerRunning === true && remoteRoomSeen.showCountdown === false, 'timer toggles propagate in realtime');

  // End of round 1, then start round 2: remote players must stay subscribed
  await hdb.update(`roomsData/${ROOM}`, { state: 'STOPPED', timerRunning: false });
  await wait(80);
  assert(remoteRoomSeen.state === 'STOPPED' && remoteRoomSeen.online === true, 'remote stays in room after round ends');
  await hdb.update(`roomsData/${ROOM}`, { matchId: 'match-2', state: 'STARTED', timerRunning: false });
  await wait(80);
  assert(remoteRoomSeen.state === 'STARTED' && remoteRoomSeen.matchId === 'match-2', 'remote stays in room when next round starts');

  // Remote leaves gracefully (ref:remove + presence cancel)
  await rdb.remove(`roomsRemotePlayers/${ROOM}/${remote.uid}`);
  rdb.onDisconnectCancel(`roomsRemotePlayers/${ROOM}/${remote.uid}`);
  await wait(80);
  assert(!hostRemoteSeen || hostRemoteSeen[remote.uid] === undefined, 'host sees remote player removed');

  // Another remote joins then drops its socket without leaving (onDisconnect presence)
  const remote2 = await connect('remote-uid-000002', ALT_URL);
  const r2db = makeDb(remote2.socket);
  await r2db.update(`roomsRemotePlayers/${ROOM}/${remote2.uid}`, { createdAt: TS, updatedAt: TS, name: 'Bob' });
  r2db.onDisconnectUpdate(`roomsRemotePlayers/${ROOM}/${remote2.uid}`, { online: false, lastOnline: TS });
  await r2db.update(`roomsRemotePlayers/${ROOM}/${remote2.uid}`, { online: true, lastOnline: TS });
  await wait(80);
  assert(hostRemoteSeen[remote2.uid] && hostRemoteSeen[remote2.uid].online === true, 'second remote player online before drop');
  remote2.socket.disconnect();
  await wait(150);
  assert(hostRemoteSeen[remote2.uid] && hostRemoteSeen[remote2.uid].online === false, 'onDisconnect marks dropped remote player offline');

  // Reconnect with a new presence session, then let the old socket's offline
  // handler run late: it must not override the newer online state.
  const remote3 = await connect('remote-uid-000003', ALT_URL);
  const r3db = makeDb(remote3.socket);
  r3db.onDisconnectUpdate(`roomsRemotePlayers/${ROOM}/${remote3.uid}`, { online: false, lastOnline: TS, presenceId: 'old-session' });
  await r3db.update(`roomsRemotePlayers/${ROOM}/${remote3.uid}`, { name: 'Cara', online: true, lastOnline: TS, presenceId: 'new-session' });
  await wait(100);
  remote3.socket.disconnect();
  await wait(150);
  const fenced = await hdb.once(`roomsRemotePlayers/${ROOM}/${remote3.uid}`);
  assert(fenced.exists() && fenced.val().online === true && fenced.val().presenceId === 'new-session', 'stale onDisconnect cannot mark a reconnected presence offline');
  await hdb.remove(`roomsRemotePlayers/${ROOM}/${remote3.uid}`);

  // Host drops -> room.online false, remote sees it
  host.socket.disconnect();
  await wait(150);
  assert(remoteRoomSeen && remoteRoomSeen.online === false, 'onDisconnect marks host room offline');

  // Room close (deleteGame)
  const host2 = await connect('host-uid-00000001', ALT_URL);
  const h2db = makeDb(host2.socket);
  await h2db.remove(`roomsLocations/${ROOM}`);
  await h2db.remove(`roomsRemotePlayers/${ROOM}`);
  await h2db.remove(`roomsData/${ROOM}`);
  await wait(120);
  assert(remoteRoomSeen === null && remoteLocationsSeen === null, 'closing room clears remote subscriptions');

  // Exports (settings sync of custom locations)
  const expId = 'EXP01';
  await h2db.set(`exports/${expId}`, { customLocations: { a: { name: 'Test' } }, selectedLocations: { a: true }, owner: 'host-uid-00000001', createdAt: TS });
  const exp = await rdb.once(`exports/${expId}`);
  assert(exp.exists() && exp.val().customLocations.a.name === 'Test', 'location export can be imported by id');
  await rdb.set(`exports/${expId}`, null);
  const expAfter = await rdb.once(`exports/${expId}`);
  assert(!expAfter.exists(), 'setting null removes export');

  // Unsafe paths are rejected server-side
  let rejected = false;
  try { await h2db.set('roomsData/__proto__/polluted', 'x'); } catch (e) { rejected = true; }
  assert(rejected, 'unsafe path rejected');
  assert(({}).polluted === undefined, 'prototype pollution did not happen');

  // Oversized value rejected
  let bigRejected = false;
  try { await h2db.set('rooms/BIG', { blob: 'x'.repeat(600 * 1024) }); } catch (e) { bigRejected = true; }
  assert(bigRejected, 'oversized value rejected');
  host2.socket.disconnect();

  remote.socket.disconnect();
  console.log('\nALL SIMULATION CHECKS PASSED');
  process.exit(0);
})().catch((err) => {
  console.error('SIMULATION FAILED:', err);
  process.exit(1);
});
