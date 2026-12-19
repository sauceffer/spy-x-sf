import React, { useEffect, useState } from 'react';
import { css } from 'emotion';
import { Button, Col, Container, Row } from 'reactstrap';
import Localized from '@components/Localized/Localized';

import Locations from '@components/Locations/Locations';
import RolePopup from '@components/RolePopup/RolePopup';
import ResultsSpies from '@components/ResultsSpies/ResultsSpies';
import { database } from '@services/realtime';
import Timer from '@components/Timer/Timer';
import Spinner from '@components/Spinner/Spinner';
import ModeratorMode from '@components/ModeratorMode/ModeratorMode';
import { showError } from '@utils/toast';
import usePresence from '@hooks/usePresence';
import { GAME_STATES } from '@app/consts';
import { logEvent } from '@utils/analytics';
import { useUserId } from '@selectors/userId';
import { useJoinedRoom } from '@selectors/sessionJoinedRoom';

import SpyCount from '@components/SpyCount/SpyCount';

// How long to wait between confirmation reads when a room snapshot looks
// empty, and how many confirmations to try before leaving the room.
const MISSING_RECHECK_MS = 1500;
const MISSING_MAX_CHECKS = 3;

export const RoomClient = ({ roomId, player }) => {
  const [userId] = useUserId();
  const [joinedRoom, setJoinedRoom] = useJoinedRoom();
  const [room, setRoom] = useState(null);
  const [gameLocations, setGameLocations] = useState({});
  const [showRole, setShowRole] = useState(false);

  useEffect(() => {
    logEvent('ROOM_CONNECTED_PLAYER');
    const roomRef = database.ref(`/roomsData/${roomId}`);
    const roomLocationsRef = database.ref(`/roomsLocations/${roomId}`);
    let disposed = false;
    const pending = {};

    const cancelMissingCheck = (key) => {
      const check = pending[key];
      if (check) {
        clearTimeout(check.timer);
        check.cancelled = true;
        delete pending[key];
      }
    };

    // A reconnect (or a cold server instance) can briefly report the room as
    // missing. Confirm a few times before sending the player back to the join
    // form, so one stale snapshot does not kick everyone out of the room.
    const scheduleMissingCheck = (key, ref, applyValue, attempt = 1) => {
      cancelMissingCheck(key);
      const check = { cancelled: false, timer: null };
      pending[key] = check;
      check.timer = setTimeout(async () => {
        if (disposed || check.cancelled) return;
        const snapshot = await ref.once('value');
        if (disposed || check.cancelled) return;
        if (snapshot && snapshot.exists() && snapshot.val()) {
          delete pending[key];
          applyValue(snapshot.val());
          return;
        }
        if (attempt >= MISSING_MAX_CHECKS) {
          delete pending[key];
          showError('interface.error_room_connection');
          setJoinedRoom(false);
          return;
        }
        scheduleMissingCheck(key, ref, applyValue, attempt + 1);
      }, MISSING_RECHECK_MS);
    };

    roomRef.on('value', (roomSnapshot) => {
      if (!roomSnapshot || !roomSnapshot.exists() || !roomSnapshot.val()) {
        scheduleMissingCheck('room', roomRef, setRoom);
        return;
      }
      cancelMissingCheck('room');
      setRoom(roomSnapshot.val());
    });
    roomLocationsRef.on('value', (roomLocationsSnapshot) => {
      if (!roomLocationsSnapshot || !roomLocationsSnapshot.exists() || !roomLocationsSnapshot.val()) {
        scheduleMissingCheck('locations', roomLocationsRef, setGameLocations);
        return;
      }
      cancelMissingCheck('locations');
      setGameLocations(roomLocationsSnapshot.val() || {});
    });

    return () => {
      disposed = true;
      cancelMissingCheck('room');
      cancelMissingCheck('locations');
      roomRef.off();
      roomLocationsRef.off();
    };
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  usePresence(`roomsRemotePlayers/${roomId}/${userId}`, joinedRoom);

  const toggleShowRole = () => {
    if (!showRole) logEvent('PLAYER_VIEW_ROLE');
    setShowRole((prevShowRole) => !prevShowRole);
  };

  const onLeaveRoom = async () => {
    logEvent('ROOM_PLAYER_LEFT');
    if (room) {
      await database.ref(`roomsRemotePlayers/${roomId}/${userId}`).remove();
    }
    setJoinedRoom(false);
  };

  if (!room) return <Row><Col className="text-center"><div className={styles.loading}><Spinner /></div></Col></Row>;

  const started = room.state === GAME_STATES.STARTED;
  const stopped = room.state === GAME_STATES.STOPPED;
  const locationsSize = Object.keys(gameLocations).length;

  return (
    <Container className={styles.container}>
      {!room.online && (
        <Row className={styles.stateContainer}>
          <Col>
            <Button color="warning" disabled block><Localized name="interface.error_room_connection" /></Button>
          </Col>
        </Row>
      )}
      {started && room.moderatorMode && <ModeratorMode />}
      <Row className={styles.stateContainer}>
        <Col>
          {started && <Button color="success" block onClick={toggleShowRole}>{player} - <Localized name="interface.show_my_role" /></Button>}
          {stopped && <Button color="danger" outline disabled block>{player} - <Localized name="interface.game_stopped" /></Button>}
          {!started && !stopped && <Button color="primary" outline disabled block>{player} - <Localized name="interface.game_connected" /></Button>}
        </Col>
      </Row>
      {started && (
        <>
          <SpyCount spyCount={room.spyCount} spies={room.spies} allSpies={room.allSpies} hideSpyCount={room.hideSpyCount} />
          <RolePopup isOpen={showRole} toggle={toggleShowRole} player={player} location={room.location} role={room.playersRoles[userId]} customLocations={gameLocations} />
        </>
      )}
      <Row className={styles.stateContainer}>
        <Col className="text-center">
          <h4><Localized name="interface.game_locations" /> ({locationsSize})</h4>
        </Col>
      </Row>
      <Locations matchId={room?.matchId} locations={gameLocations} location={!started && room.location} prevLocation={room.prevLocation} />
      {started && (
        <Row className={styles.timerContainer}>
          <Col>
            <Timer initialValue={room.time} running={room.timerRunning} showCountdown={room.showCountdown} />
          </Col>
        </Row>
      )}
      {!started && (
        <ResultsSpies className={styles.spiesContainer} spies={room.spies} />
      )}
      <Row className={`${styles.linkContainer} justify-content-center`}>
        <Col>
          <Button color="danger" block onClick={onLeaveRoom}><Localized name="interface.leave_room" /></Button>
        </Col>
      </Row>
    </Container>
  );
};

const styles = {
  loading: css({
    marginTop: 30,
    marginBottom: 30,
    display: 'inline-block',
  }),
  container: css({
    marginTop: 50,
    marginBottom: 50,
    display: 'inline-block',
  }),
  stateContainer: css({
    marginBottom: 20,
  }),
  timerContainer: css({
    marginTop: 30,
  }),
  spiesContainer: css({
    marginTop: 20,
    fontWeight: 'bold',
  }),
  linkContainer: css({
    marginTop: 50,
  }),
};

export default React.memo(RoomClient);
