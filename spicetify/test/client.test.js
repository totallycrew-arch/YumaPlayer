import test from "node:test";
import assert from "node:assert/strict";
import { TogetherClient } from "../src/client.js";

const SESSION = "sess-01HXYZ";

/** Dispatch frames through a never-connected client and record handler calls. */
function harness() {
  const calls = [];
  const record = (name) => (payload) => calls.push({ name, payload });
  const client = new TogetherClient({
    onWelcome: record("welcome"),
    onRoomState: record("roomState"),
    onNotice: record("notice"),
    onStopped: record("stopped"),
    onJoinRequest: record("joinRequest"),
    onControlRequest: record("controlRequest"),
    onAddTrackRequest: record("addTrackRequest"),
    onParticipantJoined: record("participantJoined"),
    onParticipantLeft: record("participantLeft"),
    onHostOffline: record("hostOffline"),
    onHostOnline: record("hostOnline"),
    onHeartbeatPong: record("heartbeatPong"),
  });
  client.sessionId = SESSION;
  client.myParticipantId = "p-host";
  return { client, calls, named: (name) => calls.filter((call) => call.name === name) };
}

test("control_request reaches the host handler only for our session", () => {
  const { client, named } = harness();
  client.dispatch(JSON.stringify({ type: "control_request", sessionId: SESSION, participantId: "p-guest", action: { type: "pause" } }));
  assert.equal(named("controlRequest").length, 1);
  assert.deepEqual(named("controlRequest")[0].payload.action, { type: "pause" });

  client.dispatch(JSON.stringify({ type: "control_request", sessionId: "sess-OTHER", participantId: "p-guest", action: { type: "play" } }));
  assert.equal(named("controlRequest").length, 1);
});

test("join_request and add_track_request reach their host handlers", () => {
  const { client, named } = harness();
  client.dispatch(JSON.stringify({ type: "join_request", sessionId: SESSION, participant: { id: "p1", name: "Ada" } }));
  client.dispatch(JSON.stringify({ type: "join_request", sessionId: "sess-OTHER", participant: { id: "p2", name: "Eve" } }));
  assert.equal(named("joinRequest").length, 1);
  assert.equal(named("joinRequest")[0].payload.name, "Ada");

  client.dispatch(
    JSON.stringify({
      type: "add_track_request",
      sessionId: SESSION,
      participantId: "p-guest",
      track: { id: "dQw4w9WgXcQ", title: "Song", artists: [], durationSec: 10 },
      mode: "PLAY_NEXT",
    }),
  );
  assert.equal(named("addTrackRequest").length, 1);
  assert.equal(named("addTrackRequest")[0].payload.mode, "PLAY_NEXT");
});

test("participant frames fire both the roster handler and the toast", () => {
  const { client, named } = harness();
  client.dispatch(JSON.stringify({ type: "participant_joined", sessionId: SESSION, participant: { id: "p1", name: "Ada" } }));
  assert.equal(named("participantJoined").length, 1);
  assert.equal(named("participantJoined")[0].payload.id, "p1");
  assert.deepEqual(named("notice")[0].payload, { kind: "info", text: "Ada joined" });

  client.dispatch(JSON.stringify({ type: "participant_left", sessionId: SESSION, participantId: "p1", reason: "x" }));
  assert.equal(named("participantLeft").length, 1);
  assert.equal(named("participantLeft")[0].payload, "p1");
  assert.equal(named("notice").length, 2);
});

test("server_error closes terminally so a declined guest cannot re-request forever", () => {
  const { client, named } = harness();
  client.dispatch(JSON.stringify({ type: "server_error", sessionId: SESSION, message: "Join rejected" }));
  assert.equal(client.stopped, true);
  assert.equal(named("stopped").length, 1);
  assert.equal(named("stopped")[0].payload, "Join rejected");
  assert.equal(named("notice").length, 0); // the terminal close reports it, not a toast
});

test("room_state still reaches the guest apply loop", () => {
  const { client, named } = harness();
  client.dispatch(JSON.stringify({ type: "room_state", state: { sessionId: SESSION, currentIndex: 3 } }));
  assert.equal(named("roomState").length, 1);
  assert.equal(named("roomState")[0].payload.currentIndex, 3);

  client.dispatch(JSON.stringify({ type: "room_state", state: { sessionId: "sess-OTHER", currentIndex: 9 } }));
  assert.equal(named("roomState").length, 1);
});

test("host_offline/host_online and heartbeat_pong reach their handlers", () => {
  const { client, named } = harness();
  client.dispatch(JSON.stringify({ type: "host_offline", sessionId: SESSION, graceMs: 150000 }));
  client.dispatch(JSON.stringify({ type: "host_online", sessionId: SESSION }));
  client.dispatch(
    JSON.stringify({
      type: "heartbeat_pong",
      sessionId: SESSION,
      pingId: 1,
      clientElapsedRealtimeMs: Date.now() - 40,
      serverElapsedRealtimeMs: 5000,
    }),
  );
  assert.equal(named("hostOffline").length, 1);
  assert.equal(named("hostOffline")[0].payload.graceMs, 150000);
  assert.equal(named("hostOnline").length, 1);
  assert.equal(named("heartbeatPong").length, 1);
  assert.equal(client.clock.snapshot().hasSample, true);
  assert.equal(typeof client.serverTimeNowMs(), "number");
  client.dispatch(JSON.stringify({ type: "host_offline", sessionId: "sess-OTHER", graceMs: 1 }));
  assert.equal(named("hostOffline").length, 1, "other session ignored");
});

test("leave sends client_leave before closing", () => {
  const { client, named } = harness();
  const sent = [];
  client.send = (message) => {
    sent.push(message);
    return true;
  };
  client.leave("Left session");
  assert.deepEqual(sent, [{ type: "client_leave", sessionId: SESSION, participantId: "p-host" }]);
  assert.equal(named("stopped")[0].payload, "Left session");
});

test("malformed frames surface as an error notice, never a crash", () => {
  const { client, named } = harness();
  client.dispatch("{not json");
  client.dispatch('{"foo":1}');
  assert.equal(named("notice").length, 2);
  assert.equal(named("notice")[0].payload.kind, "error");
});
