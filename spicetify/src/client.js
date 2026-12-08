/*
 * YumaPlayer (2026) | GPL-3.0 License | Contributors: see git history
 *
 * WebSocket client for the Music Together relay — the JS counterpart of
 * :together's TogetherClient: hello handshake, session-filtered inbound
 * dispatch, heartbeat keep-alive and automatic reconnect with backoff.
 * Browser sockets cannot send Authorization headers, so the bearer token
 * travels as ?token= on the upgrade URL (relay accepts both).
 */
import { buildClientHello, buildHeartbeatPing, decodeMessage, belongsToSession } from "./protocol.js";

const HEARTBEAT_INTERVAL_MS = 20_000;
const INITIAL_BACKOFF_MS = 1_000;
const MAX_BACKOFF_MS = 30_000;
const CLOSE_NORMAL = 1000;

export class TogetherClient {
  /**
   * @param {object} handlers
   * @param {(welcome: object) => void} handlers.onWelcome
   * @param {(state: object) => void} handlers.onRoomState
   * @param {(notice: {kind: "info"|"error", text: string}) => void} handlers.onNotice
   * @param {(reason: string) => void} handlers.onStopped called only after a
   *   terminal event (kick/ban) or explicit close — reconnects stay silent
   * @param {(participant: object) => void} [handlers.onJoinRequest] pending guest (host)
   * @param {(request: object) => void} [handlers.onControlRequest] guest control (host)
   * @param {(request: object) => void} [handlers.onAddTrackRequest] guest add (host)
   * @param {(participant: object) => void} [handlers.onParticipantJoined]
   * @param {(participantId: string) => void} [handlers.onParticipantLeft]
   */
  constructor(handlers) {
    this.handlers = handlers;
    this.ws = null;
    this.sessionId = null;
    this.pingId = 0;
    this.heartbeatTimer = null;
    this.reconnectTimer = null;
    this.backoffMs = INITIAL_BACKOFF_MS;
    this.stopped = true;
    this.intent = null; // {wsUrl, sessionKey, displayName, token}
  }

  /** Open (or reopen) the socket and send client_hello. Safe to call twice. */
  connect({ wsUrl, sessionId, sessionKey, displayName, token }) {
    this.intent = { wsUrl, sessionId, sessionKey, displayName, token };
    this.sessionId = sessionId;
    this.stopped = false;
    this.backoffMs = INITIAL_BACKOFF_MS;
    this.openSocket();
  }

  /** Terminal close: no reconnect. */
  close(reason = "Disconnected") {
    this.stopped = true;
    this.teardown();
    this.handlers.onStopped?.(reason);
  }

  /** @returns {boolean} true when the frame went out on an open socket */
  send(message) {
    if (this.ws?.readyState === WebSocket.OPEN) {
      this.ws.send(JSON.stringify(message));
      return true;
    }
    return false;
  }

  openSocket() {
    if (this.stopped) return;
    this.teardown();
    const { wsUrl, sessionId, sessionKey, displayName, token } = this.intent;
    const url = new URL(wsUrl);
    if (token) url.searchParams.set("token", token);

    let ws;
    try {
      ws = new WebSocket(url.toString());
    } catch {
      this.scheduleReconnect("Invalid server websocket URL");
      return;
    }
    this.ws = ws;

    ws.onopen = () => {
      this.backoffMs = INITIAL_BACKOFF_MS;
      this.send(buildClientHello({ sessionId, sessionKey, clientId: clientId(), displayName }));
      this.startHeartbeat(sessionId);
      this.handlers.onNotice?.({ kind: "info", text: "Connected to session" });
    };

    ws.onmessage = (event) => this.dispatch(event.data);

    ws.onclose = (event) => {
      this.stopHeartbeat();
      // Any close we did not initiate (relay restart, network blip) → backoff
      // reconnect; explicit close() nulls handlers, so this never fires then.
      if (this.stopped) return;
      this.scheduleReconnect(`Connection lost (code ${event.code})`);
    };

    ws.onerror = () => {
      // onclose follows and drives the reconnect decision.
    };
  }

  dispatch(text) {
    let decoded;
    try {
      decoded = decodeMessage(text);
    } catch (error) {
      this.handlers.onNotice?.({ kind: "error", text: `Bad frame from relay: ${error.message}` });
      return;
    }
    const { type, message } = decoded;
    switch (type) {
      case "server_welcome":
        if (belongsToSession(message, this.sessionId)) {
          this.myParticipantId = message.participantId;
          this.handlers.onWelcome?.(message);
        }
        break;
      case "room_state":
        if (belongsToSession(message, this.sessionId)) this.handlers.onRoomState?.(message.state);
        break;
      case "server_error":
        // Android parity: a relay error is terminal (Session not found,
        // Invalid sessionKey, Join rejected) — reconnecting can never
        // succeed, and a declined guest would otherwise re-request forever.
        this.close(message.message || "Server error");
        break;
      case "kick":
      case "ban":
        if (message.sessionId === this.sessionId && message.participantId === this.myParticipantId) {
          this.close(message.reason || (type === "kick" ? "Kicked" : "Banned"));
        }
        break;
      case "join_decision":
        if (message.sessionId === this.sessionId && message.participantId === this.myParticipantId) {
          this.handlers.onNotice?.({
            kind: message.approved ? "info" : "error",
            text: message.approved ? "Host approved your join" : "Host declined your join",
          });
        }
        break;
      case "heartbeat_pong":
        break;
      case "join_request":
        if (belongsToSession(message, this.sessionId)) this.handlers.onJoinRequest?.(message.participant);
        break;
      case "control_request":
        if (belongsToSession(message, this.sessionId)) this.handlers.onControlRequest?.(message);
        break;
      case "add_track_request":
        if (belongsToSession(message, this.sessionId)) this.handlers.onAddTrackRequest?.(message);
        break;
      case "participant_joined":
        this.handlers.onParticipantJoined?.(message.participant);
        this.handlers.onNotice?.({ kind: "info", text: `${message.participant?.name ?? "Someone"} joined` });
        break;
      case "participant_left":
        this.handlers.onParticipantLeft?.(message.participantId);
        this.handlers.onNotice?.({ kind: "info", text: "A participant left" });
        break;
      default:
        // host_transfer / host_transferred and future types: guests reconcile
        // through room_state only, hosts own the frames handled above.
        break;
    }
  }

  startHeartbeat(sessionId) {
    this.stopHeartbeat();
    this.heartbeatTimer = setInterval(() => {
      this.pingId += 1;
      this.send(buildHeartbeatPing({ sessionId, pingId: this.pingId, clientElapsedRealtimeMs: Date.now() }));
    }, HEARTBEAT_INTERVAL_MS);
  }

  stopHeartbeat() {
    if (this.heartbeatTimer) clearInterval(this.heartbeatTimer);
    this.heartbeatTimer = null;
  }

  scheduleReconnect(notice) {
    if (this.stopped || this.reconnectTimer) return;
    this.handlers.onNotice?.({ kind: "error", text: `${notice} — retrying…` });
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      this.openSocket();
    }, this.backoffMs);
    this.backoffMs = Math.min(this.backoffMs * 2, MAX_BACKOFF_MS);
  }

  teardown() {
    this.stopHeartbeat();
    if (this.reconnectTimer) clearTimeout(this.reconnectTimer);
    this.reconnectTimer = null;
    if (this.ws) {
      this.ws.onopen = this.ws.onmessage = this.ws.onclose = this.ws.onerror = null;
      try {
        this.ws.close(CLOSE_NORMAL, "Disconnect");
      } catch {
        // Socket already dead.
      }
      this.ws = null;
    }
  }
}

let cachedClientId = null;
function clientId() {
  if (!cachedClientId) {
    cachedClientId = `spicetify-${Math.random().toString(36).slice(2, 10)}`;
  }
  return cachedClientId;
}
