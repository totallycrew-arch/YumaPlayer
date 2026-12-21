/*
 * YumaPlayer (2026) | GPL-3.0 License | Contributors: see git history
 *
 * Wire-protocol builders and decoder for the Music Together relay — the JS
 * counterpart of :together's TogetherMessages/TogetherJson (ADR-017: the
 * Kotlin module stays the specification). JSON shape contract:
 *   - class discriminator is "type" (TogetherJson.classDiscriminator)
 *   - all fields are written (encodeDefaults = true), nulls omitted
 * Conformance is enforced both ways by test/protocol.test.js and
 * together/.../SpicetifyWireFixtureTest.kt over test/fixtures/*.json.
 */

export const PROTOCOL_VERSION = 2;

/** client_hello — first frame after the socket opens. */
export function buildClientHello({ sessionId, sessionKey, clientId, displayName }) {
  return {
    type: "client_hello",
    protocolVersion: PROTOCOL_VERSION,
    sessionId,
    sessionKey,
    clientId,
    displayName,
  };
}

/** client_leave — explicit leave so the relay ends the room without waiting for grace. */
export function buildClientLeave({ sessionId, participantId }) {
  return {
    type: "client_leave",
    sessionId,
    participantId,
  };
}

/** control_request — guest → host playback control; the relay routes it to the host. */
export function buildControlRequest({ sessionId, participantId, action }) {
  return {
    type: "control_request",
    sessionId,
    participantId,
    action,
  };
}

/** room_state — host → relay, broadcast to every connected (non-pending) guest. */
export function buildRoomStateMessage(state) {
  return {
    type: "room_state",
    state,
  };
}

/** join_decision — host answers a pending join_request (relay welcomes or closes them). */
export function buildJoinDecision({ sessionId, participantId, approved }) {
  return {
    type: "join_decision",
    sessionId,
    participantId,
    approved,
  };
}

/** kick — host removes a participant (relay tells them "Removed by host"). */
export function buildKick({ sessionId, participantId, reason }) {
  const frame = { type: "kick", sessionId, participantId };
  if (reason !== undefined && reason !== null) frame.reason = reason; // kotlinx omits nulls
  return frame;
}

/** heartbeat_ping — keep-alive and clock sync; the relay answers heartbeat_pong. */
export function buildHeartbeatPing({ sessionId, pingId, clientElapsedRealtimeMs }) {
  return {
    type: "heartbeat_ping",
    sessionId,
    pingId,
    clientElapsedRealtimeMs,
  };
}

/**
 * Decode one inbound text frame.
 * @returns {{type: string, message: object}} the parsed message
 * @throws {Error} on malformed JSON or a missing/blank "type"
 */
export function decodeMessage(text) {
  let message;
  try {
    message = JSON.parse(text);
  } catch {
    throw new Error("malformed JSON frame");
  }
  if (message === null || typeof message !== "object" || typeof message.type !== "string" || message.type === "") {
    throw new Error("frame missing type discriminator");
  }
  return { type: message.type, message };
}

/**
 * True when a room_state frame belongs to our session. Mirrors TogetherClient's
 * runLoop filter so a stale frame from another room can never drive playback.
 */
export function belongsToSession(message, sessionId) {
  const state = message.state ?? message;
  return typeof state.sessionId === "string" && state.sessionId === sessionId;
}
