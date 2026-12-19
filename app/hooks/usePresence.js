import { useEffect } from 'react';
import { database, databaseServerTimestamp } from '@services/realtime';

export const isOfflineForDatabase = {
  online: false,
  lastOnline: databaseServerTimestamp,
};

export const isOnlineForDatabase = {
  online: true,
  lastOnline: databaseServerTimestamp,
};

// Every connection session gets its own id. The offline handler registered on
// an old socket carries the old id, so if the browser reconnects (Vercel
// Functions close WebSockets after 5 minutes) and the old handler lands late,
// the server sees the mismatch and keeps the player marked online.
const newPresenceId = () => `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;

export const usePresence = (path, check) => {
  useEffect(() => {
    if (!check) return undefined;

    const presenceRef = database.ref('.info/connected');
    const pathRef = database.ref(path);
    let onDisconnect;

    presenceRef.on('value', (snapshot) => {
      // When we are offline the server's disconnect handler already marks the
      // room/player offline, so there is nothing to write from here.
      if (!snapshot || snapshot.val() === false) return;

      const presenceId = newPresenceId();
      const offline = { ...isOfflineForDatabase, presenceId };
      const online = { ...isOnlineForDatabase, presenceId };

      onDisconnect = pathRef.onDisconnect();
      onDisconnect.update(offline).then(() => pathRef.update(online)).catch((err) => console.log('onDisconnect error', err)); // eslint-disable-line no-console
    });

    return () => {
      if (onDisconnect) {
        onDisconnect.cancel();
      }
      presenceRef.off();
      pathRef.off();
    };
  }, [check, path]);
};

export default usePresence;
