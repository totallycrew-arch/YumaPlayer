/*
 * YumaPlayer (2026) | GPL-3.0 License | Contributors: see git history
 *
 * Guest → host control sender: subscribes to local player events and turns
 * them into control_request frames (Android parity: requestTogetherControl +
 * TogetherPlaybackEchoPolicy). Three guards keep the two apply loops from
 * fighting each other:
 *   1. echo suppression — our own room-state applies are never re-sent as
 *      user intent (our pause()/play() fire onplaypause too, verified live);
 *   2. pending control   — room states that do not yet reflect a sent
 *      control are not applied, so the 500ms broadcast cannot revert the
 *      user's action while the host catches up;
 *   3. settings gate     — allowGuestsToControlPlayback=false notifies,
 *      sends nothing and reverts the local change through onBlocked.
 * Pure decisions live in control.js; this file is event wiring + state.
 * Covered by test/guestcontrol.test.js.
 */
import {
  ECHO_SUPPRESSION_MS,
  NOTICE_DEBOUNCE_MS,
  PENDING_TIMEOUT_MS,
  buildPlayPauseAction,
  buildSeekToTrackAction,
  dedupeAllows,
  evaluatePending,
  isAutoAdvance,
  isPlayPauseEcho,
  isTrackChangeEcho,
  trackIdForUri,
} from "./control.js";
import { buildControlRequest } from "./protocol.js";

export class GuestControl {
  /**
   * @param {object} deps
   * @param {{isPlaying: Function, getUri: Function, getProgress: Function,
   *   getDuration: Function, onEvent: Function, offEvent: Function}} deps.adapter
   *   player adapter (player.js in production, a fake in tests)
   * @param {() => number} deps.now clock in ms
   * @param {(message: object) => boolean} deps.send wire frame; false when it did not go out
   * @param {(kind: "info"|"error", text: string) => void} deps.notify
   * @param {() => object|null} deps.getRoom latest room state (null before the first)
   * @param {() => string|null} deps.getParticipantId our id from server_welcome
   * @param {() => Record<string, string>} deps.getMatchCache persisted trackId → uri
   * @param {() => void} deps.onBlocked control disabled by host → revert local change
   */
  constructor({ adapter, now, send, notify, getRoom, getParticipantId, getMatchCache, onBlocked }) {
    this.adapter = adapter;
    this.now = now;
    this.send = send;
    this.notify = notify;
    this.getRoom = getRoom;
    this.getParticipantId = getParticipantId;
    this.getMatchCache = getMatchCache;
    this.onBlocked = onBlocked;
    this.handlers = {
      onplaypause: () => this.onPlayPause(),
      songchange: (event) => this.onSongChange(event),
      onprogress: () => this.onProgress(),
    };
    this.running = false;
    this.resetTransient();
  }

  /** Attach listeners and start a fresh control state (per join). */
  start() {
    if (this.running) return;
    this.resetTransient();
    this.currentUri = this.adapter.getUri();
    for (const [type, handler] of Object.entries(this.handlers)) this.adapter.onEvent(type, handler);
    this.running = true;
  }

  /** Detach listeners and forget all session state (leave / reset). */
  stop() {
    if (this.running) {
      for (const [type, handler] of Object.entries(this.handlers)) this.adapter.offEvent(type, handler);
      this.running = false;
    }
    this.resetTransient();
  }

  resetTransient() {
    this.applying = 0;
    this.suppressUntilMs = 0;
    this.lastRemoteIsPlaying = null;
    this.lastRemoteUri = null;
    this.pending = null;
    this.lastSent = null;
    this.lastProgress = null;
    this.currentUri = null;
    this.lastNotice = null;
  }

  // ---- remote-apply bookkeeping (called by guest.js around player calls) ----

  /** Open a remote apply: bump the depth and start the echo window. */
  beginRemote(note = {}) {
    this.applying += 1;
    this.noteRemote(note);
  }

  /** Close a remote apply; refresh the window since events can land late. */
  endRemote() {
    this.applying -= 1;
    this.suppressUntilMs = this.now() + ECHO_SUPPRESSION_MS;
  }

  /** Run one synchronous apply with echo bookkeeping around it. */
  remote(fn, note) {
    this.beginRemote(note);
    try {
      return fn();
    } finally {
      this.endRemote();
    }
  }

  noteRemote(note = {}) {
    this.suppressUntilMs = this.now() + ECHO_SUPPRESSION_MS;
    if (note.isPlaying !== undefined) this.lastRemoteIsPlaying = note.isPlaying;
    if (note.uri !== undefined) this.lastRemoteUri = note.uri;
  }

  echoState() {
    return {
      applying: this.applying > 0,
      suppressUntilMs: this.suppressUntilMs,
      lastRemoteIsPlaying: this.lastRemoteIsPlaying,
      lastRemoteUri: this.lastRemoteUri,
    };
  }

  /**
   * Consume the pending-control guard for an incoming room state.
   * @param {object} room
   * @returns {boolean} false → the state must not be applied yet
   */
  consumePending(room, nowMs) {
    const result = evaluatePending(this.pending, room, nowMs);
    if (result.action === "clear") this.pending = null;
    if (result.notice) this.notice("error", result.notice, "pending-track-change");
    return result.action !== "skip";
  }

  clearPending() {
    this.pending = null;
  }

  // ---- event handlers ----

  onPlayPause() {
    const now = this.now();
    const isPlaying = this.adapter.isPlaying();
    if (isPlayPauseEcho(this.echoState(), isPlaying, now)) return;
    const room = this.getRoom();
    if (!room) return;
    const action = buildPlayPauseAction(isPlaying);
    if (!this.gate(room)) return;
    if (!dedupeAllows(action, this.lastSent, now)) return;
    this.sendControl(action, { desiredIsPlaying: isPlaying }, room, now);
  }

  onSongChange(event) {
    const now = this.now();
    const uri = event?.data?.item?.uri ?? this.adapter.getUri();
    const previousUri = this.currentUri;
    const previousProgress = this.lastProgress;
    this.currentUri = uri;
    this.lastProgress = null;
    if (isTrackChangeEcho(this.echoState(), uri, now)) return;
    if (isAutoAdvance(previousProgress, previousUri)) {
      console.log("[yuma-together] auto-advance — no skip sent");
      return;
    }
    const room = this.getRoom();
    if (!room || !uri) return;
    if (!this.gate(room)) return;
    const trackId = trackIdForUri(this.getMatchCache(), uri, room.queue);
    if (!trackId) {
      this.notice("error", "Not a room track — skip not sent", "skip-unmapped");
      return;
    }
    const action = buildSeekToTrackAction(trackId, 0);
    if (!dedupeAllows(action, this.lastSent, now)) return;
    this.sendControl(action, { desiredTrackId: trackId }, room, now);
  }

  onProgress() {
    this.lastProgress = {
      uri: this.adapter.getUri(),
      positionMs: this.adapter.getProgress(),
      durationMs: this.adapter.getDuration(),
    };
  }

  // ---- gates and wire ----

  /** Host switch for allowGuestsToControlPlayback; false → notify + revert. */
  gate(room) {
    if (room.settings?.allowGuestsToControlPlayback === true) return true;
    this.notice("error", "Guest control is disabled by the host", "control-disabled");
    this.onBlocked();
    return false;
  }

  sendControl(action, desired, room, now) {
    const participantId = this.getParticipantId();
    if (!participantId) return; // no server_welcome yet — nothing to address
    const sent = this.send(
      buildControlRequest({ sessionId: room.sessionId, participantId, action }),
    );
    if (!sent) return; // socket not open: no pending either, applies continue
    this.pending = { ...desired, requestedAtMs: now, expiresAtMs: now + PENDING_TIMEOUT_MS };
    this.lastSent = { action, atMs: now };
    console.log(`[yuma-together] control ${action.type} -> sent`);
  }

  notice(kind, text, key = text) {
    const now = this.now();
    if (this.lastNotice && this.lastNotice.key === key && now - this.lastNotice.atMs < NOTICE_DEBOUNCE_MS) {
      return;
    }
    this.lastNotice = { key, atMs: now };
    this.notify(kind, text);
  }
}
