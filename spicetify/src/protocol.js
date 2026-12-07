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

export const PROTOCOL_VERSION = 1;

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

/** control_request — guest → host playback control; the relay routes it to the host. */
export function buildControlRequest({ sessionId, participantId, action }) {
  return {
    type: "control_request",
    sessionId,
    participantId,
    action,
  };
}

/** heartbeat_ping — keep-alive; the relay answers heartbeat_pong. */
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
