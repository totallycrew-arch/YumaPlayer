import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  PROTOCOL_VERSION,
  belongsToSession,
  buildClientHello,
  buildClientLeave,
  buildControlRequest,
  buildHeartbeatPing,
  buildJoinDecision,
  buildKick,
  buildRoomStateMessage,
  decodeMessage,
} from "../src/protocol.js";
import { buildPlayPauseAction, buildSeekToTrackAction } from "../src/control.js";

const fixturesDir = join(dirname(fileURLToPath(import.meta.url)), "fixtures");
const load = (name) => readFileSync(join(fixturesDir, name), "utf8");

test("every fixture decodes with a known type discriminator", () => {
  const files = readdirSync(fixturesDir).filter((file) => file.endsWith(".json"));
  assert.ok(files.length >= 6, `expected fixtures, found ${files.length}`);
  for (const file of files) {
    const { type } = decodeMessage(readFileSync(join(fixturesDir, file), "utf8"));
    assert.equal(typeof type, "string");
    assert.ok(type.length > 0, file);
  }
});

test("client_hello builder emits exactly the fixture's field set", () => {
  const fixture = JSON.parse(load("client_hello.json"));
  const built = buildClientHello({
    sessionId: fixture.sessionId,
    sessionKey: fixture.sessionKey,
    clientId: fixture.clientId,
    displayName: fixture.displayName,
  });
  assert.deepEqual(Object.keys(built).sort(), Object.keys(fixture).sort());
  assert.equal(built.type, "client_hello");
  assert.equal(built.protocolVersion, PROTOCOL_VERSION);
});

test("heartbeat_ping builder emits exactly the fixture's field set", () => {
  const fixture = JSON.parse(load("heartbeat_ping.json"));
  const built = buildHeartbeatPing({
    sessionId: fixture.sessionId,
    pingId: fixture.pingId,
    clientElapsedRealtimeMs: fixture.clientElapsedRealtimeMs,
  });
  assert.deepEqual(Object.keys(built).sort(), Object.keys(fixture).sort());
  assert.equal(built.type, "heartbeat_ping");
});

test("server_welcome fixture carries role, pending flag and room settings", () => {
  const { message } = decodeMessage(load("server_welcome.json"));
  assert.equal(message.role, "GUEST");
  assert.equal(message.isPending, false);
  assert.equal(message.protocolVersion, PROTOCOL_VERSION);
  assert.equal(typeof message.settings.requireHostApprovalToJoin, "boolean");
});

test("room_state fixture is session-filterable and carries the v2 queue window", () => {
  const { message } = decodeMessage(load("room_state.json"));
  assert.ok(belongsToSession(message, "sess-01HXYZ"));
  assert.ok(!belongsToSession(message, "sess-OTHER"));
  assert.equal(message.state.queue.length, 2);
  assert.equal(message.state.currentIndex, 0);
  assert.equal(message.state.lastActorId, "");
  assert.equal(message.state.positionMs, 65432);
  assert.equal(message.state.revision, 7);
  assert.equal(message.state.sentAtServerMs, 1700000000123);
  assert.equal(message.state.windowStartIndex, 12);
  assert.equal(message.state.queue[0].instanceId, "uid-entry-1");
});

test("client_leave builder reproduces the fixture exactly", () => {
  const fixture = JSON.parse(load("client_leave.json"));
  const built = buildClientLeave({ sessionId: fixture.sessionId, participantId: fixture.participantId });
  assert.deepEqual(built, fixture);
  assert.equal(PROTOCOL_VERSION, 2);
});

test("host_offline and host_online fixtures decode", () => {
  const offline = decodeMessage(load("host_offline.json")).message;
  assert.equal(offline.type, "host_offline");
  assert.equal(offline.graceMs, 150000);
  const online = decodeMessage(load("host_online.json")).message;
  assert.equal(online.type, "host_online");
});

test("control_request fixture keeps the typed seek action", () => {
  const { message } = decodeMessage(load("control_request.json"));
  assert.equal(message.action.type, "seek_to");
  assert.equal(message.action.positionMs, 65000);
});

test("control_request builder reproduces the fixture exactly", () => {
  const fixture = JSON.parse(load("control_request.json"));
  const built = buildControlRequest({
    sessionId: fixture.sessionId,
    participantId: fixture.participantId,
    action: { type: fixture.action.type, positionMs: fixture.action.positionMs },
  });
  assert.deepEqual(built, fixture);
});

test("play/pause control actions carry only the discriminator", () => {
  const base = { sessionId: "sess-01HXYZ", participantId: "p-guest" };
  assert.deepEqual(buildControlRequest({ ...base, action: buildPlayPauseAction(true) }), {
    type: "control_request",
    sessionId: "sess-01HXYZ",
    participantId: "p-guest",
    action: { type: "play" },
  });
  assert.deepEqual(buildControlRequest({ ...base, action: buildPlayPauseAction(false) }).action, { type: "pause" });
});

test("seek_to_track control action always writes positionMs", () => {
  const built = buildControlRequest({
    sessionId: "sess-01HXYZ",
    participantId: "p-guest",
    action: buildSeekToTrackAction("trk-2", 0),
  });
  assert.deepEqual(built.action, { type: "seek_to_track", trackId: "trk-2", positionMs: 0 });
  assert.deepEqual(Object.keys(built).sort(), ["action", "participantId", "sessionId", "type"]);
});

test("malformed frames are rejected loudly", () => {
  assert.throws(() => decodeMessage("{not json"));
  assert.throws(() => decodeMessage('{"foo":1}'));
  assert.throws(() => decodeMessage("null"));
});

test("room_state builder reproduces the fixture exactly", () => {
  const fixture = JSON.parse(load("room_state.json"));
  const built = buildRoomStateMessage(fixture.state);
  assert.deepEqual(built, fixture);
  assert.equal(built.state.queueHash, "fixture-hash-0001");
});

test("join_decision builder reproduces the fixture exactly", () => {
  const fixture = JSON.parse(load("join_decision.json"));
  const built = buildJoinDecision({
    sessionId: fixture.sessionId,
    participantId: fixture.participantId,
    approved: fixture.approved,
  });
  assert.deepEqual(built, fixture);
});

test("kick builder writes the Kotlin field set and omits a null reason", () => {
  const built = buildKick({ sessionId: "sess-01HXYZ", participantId: "p-guest" });
  assert.deepEqual(Object.keys(built).sort(), ["participantId", "sessionId", "type"]);
  assert.equal(built.type, "kick");
  const withReason = buildKick({ sessionId: "sess-01HXYZ", participantId: "p-guest", reason: "Removed by host" });
  assert.equal(withReason.reason, "Removed by host");
});
