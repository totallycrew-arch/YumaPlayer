/*
 * YumaPlayer (2026) | GPL-3.0 License | Contributors: see git history
 *
 * WebSocket client for the Music Together relay — the JS counterpart of
 * :together's TogetherClient: hello handshake, session-filtered inbound
 * dispatch, heartbeat keep-alive with relay clock sync (heartbeat_pong), host
 * outage notifications (host_offline/host_online) and automatic reconnect
 * inside a 150 s grace window after an established session. Browser sockets
 * cannot send Authorization headers, so the bearer token travels as ?token=
 * on the upgrade URL (relay accepts both).
 */
import { buildClientHello, buildClientLeave, buildHeartbeatPing, decodeMessage, belongsToSession } from "./protocol.js";
import { TogetherClock } from "./sync.js";

const HEARTBEAT_INTERVAL_MS = 2_000;
const INITIAL_BACKOFF_MS = 1_000;
const MAX_BACKOFF_MS = 10_000;
const RECONNECT_GRACE_MS = 150_000;
const MIN_ESTABLISHED_SESSION_MS = 5_000;
const CLOSE_NORMAL = 1000;

export class TogetherClient {
  /**
   * @param {object} handlers
   * @param {(welcome: object) => void} handlers.onWelcome
   * @param {(state: object) => void} handlers.onRoomState
   * @param {(notice: {kind: "info"|"error", text: string}) => void} handlers.onNotice
   * @param {(reason: string) => void} handlers.onStopped called only after a
   *   terminal event (kick/ban/grace expiry) or explicit close
   * @param {(payload: {graceMs: number}) => void} [handlers.onHostOffline]
   * @param {() => void} [handlers.onHostOnline]
   * @param {(state: {attempt: number, graceDeadlineMs: number}) => void} [handlers.onReconnecting]
   * @param {(participant: object) => void} [handlers.onJoinRequest] pending guest (host)
   * @param {(request: object) => void} [handlers.onControlRequest] guest control (host)
   * @param {(request: object) => void} [handlers.onAddTrackRequest] guest add (host)
   * @param {(participant: object) => void} [handlers.onParticipantJoined]
   * @param {(participantId: string) => void} [handlers.onParticipantLeft]
   * @param {(payload: object) => void} [handlers.onHeartbeatPong]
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
    this.clock = new TogetherClock();
    this.everConnected = false;
    this.connectedAtMs = 0;
    this.graceDeadlineMs = 0;
    this.reconnectAttempt = 0;
  }

  /** Estimated relay-server monotonic clock, or null until the first pong. */
  serverTimeNowMs() {
    const snapshot = this.clock.snapshot();
    return snapshot.hasSample ? Date.now() + snapshot.estimatedOffsetMs : null;
  }

  /** Open (or reopen) the socket and send client_hello. Safe to call twice. */
  connect({ wsUrl, sessionId, sessionKey, displayName, token }) {
    this.intent = { wsUrl, sessionId, sessionKey, displayName, token };
    this.sessionId = sessionId;
    this.stopped = false;
    this.backoffMs = INITIAL_BACKOFF_MS;
    this.everConnected = false;
    this.connectedAtMs = 0;
    this.graceDeadlineMs = 0;
    this.reconnectAttempt = 0;
    this.clock.reset();
    this.openSocket();
  }

  /** Terminal close: no reconnect. */
  close(reason = "Disconnected") {
    this.stopped = true;
    this.teardown();
    this.handlers.onStopped?.(reason);
  }

  /** Explicit leave: tell the relay first so it can end the room immediately. */
  leave(reason = "Left session") {
    this.send(buildClientLeave({ sessionId: this.sessionId, participantId: this.myParticipantId }));
    this.close(reason);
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
      this.connectedAtMs = Date.now();
      this.everConnected = true;
      this.send(buildClientHello({ sessionId, sessionKey, clientId: clientId(), displayName }));
      this.startHeartbeat(sessionId);
      this.handlers.onNotice?.({ kind: "info", text: "Connected to session" });
    };

    ws.onmessage = (event) => this.dispatch(event.data);

    ws.onclose = (event) => {
      this.stopHeartbeat();
      const wasConnected = this.connectedAtMs > 0;
      const ranMs = wasConnected ? Date.now() - this.connectedAtMs : 0;
      this.connectedAtMs = 0;
      // Any close we did not initiate (relay restart, network blip, host
      // outage) → reconnect inside the grace window; explicit close() sets
      // stopped so this never fires then.
      if (this.stopped) return;
      const now = Date.now();
      if (this.graceDeadlineMs === 0 || (wasConnected && ranMs >= MIN_ESTABLISHED_SESSION_MS)) {
        this.graceDeadlineMs = now + RECONNECT_GRACE_MS;
      }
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
        // Invalid sessionKey, Join rejected, PROTOCOL_MISMATCH, grace
        // expired) — reconnecting can never succeed. The message is shown
        // verbatim so outdated clients see the explicit update prompt.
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
      case "heartbeat_pong": {
        if (message.sessionId === this.sessionId && Number.isFinite(message.clientElapsedRealtimeMs)) {
          const receivedAtMs = Date.now();
          const snapshot = this.clock.onPong(
            message.clientElapsedRealtimeMs,
            receivedAtMs,
            message.serverElapsedRealtimeMs,
          );
          this.handlers.onHeartbeatPong?.({ pong: message, clock: snapshot, receivedAtMs });
        }
        break;
      }
      case "host_offline":
        if (message.sessionId === this.sessionId) {
          this.handlers.onHostOffline?.({ graceMs: message.graceMs, message });
        }
        break;
      case "host_online":
        if (message.sessionId === this.sessionId) {
          this.handlers.onHostOnline?.(message);
        }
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
    const ping = () => {
      this.pingId += 1;
      this.send(buildHeartbeatPing({ sessionId, pingId: this.pingId, clientElapsedRealtimeMs: Date.now() }));
    };
    ping();
    this.heartbeatTimer = setInterval(ping, HEARTBEAT_INTERVAL_MS);
  }

  stopHeartbeat() {
    if (this.heartbeatTimer) clearInterval(this.heartbeatTimer);
    this.heartbeatTimer = null;
  }

  scheduleReconnect(notice) {
    if (this.stopped || this.reconnectTimer) return;
    const now = Date.now();
    if (this.graceDeadlineMs === 0) this.graceDeadlineMs = now + RECONNECT_GRACE_MS;
    if (now >= this.graceDeadlineMs) {
      this.close("Connection lost");
      return;
    }
    this.reconnectAttempt += 1;
    this.handlers.onReconnecting?.({ attempt: this.reconnectAttempt, graceDeadlineMs: this.graceDeadlineMs });
    this.handlers.onNotice?.({ kind: "error", text: `${notice} — retrying…` });
    const delay = Math.min(this.backoffMs, Math.max(1, this.graceDeadlineMs - now));
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      if (Date.now() >= this.graceDeadlineMs) {
        this.close("Connection lost");
        return;
      }
      this.openSocket();
    }, delay);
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
