/*
 * YumaPlayer (2026) | GPL-3.0 License | Contributors: see git history
 *
 * Guest session coordinator: owns the relay client, runs the planner against
 * every room state and executes its ops against the Spotify player (the
 * impure half of the planner/executor split). Mirrors the Android guest flow:
 * resolve track → switch → play/pause/seek with drift correction — and turns
 * local user actions back into control_request frames (GuestControl), with
 * echo bookkeeping around every player call so our own applies are never
 * reported as user intent.
 */
import { resolveCode } from "./api.js";
import { TogetherClient } from "./client.js";
import { GuestControl } from "./guestcontrol.js";
import { planApply } from "./planner.js";
import * as player from "./player.js";
import { loadCache, resolveTrack } from "./resolver.js";

export class GuestSession {
  /**
   * @param {{serverUrl: string, bearerToken: string, displayName: string}} settings
   * @param {(kind: "info"|"error", text: string) => void} notify
   */
  constructor(settings, notify) {
    this.settings = settings;
    this.notify = notify;
    this.client = null;
    this.control = new GuestControl({
      adapter: player,
      now: () => Date.now(),
      send: (message) => (this.client ? this.client.send(message) : false),
      getParticipantId: () => this.client?.myParticipantId ?? null,
      notify: (kind, text) => this.notify(kind, text),
      getRoom: () => this.latestRoom,
      getMatchCache: () => loadCache(),
      onBlocked: () => {
        // Host disabled control: drop the guard and revert the local change.
        this.control.clearPending();
        this.replan();
      },
    });
    this.resetState();
  }

  get joined() {
    return this.sessionId !== null;
  }

  resetState() {
    this.sessionId = null;
    this.currentTrackId = null;
    this.resolution = { trackId: null, state: "idle", uri: null };
    this.lastAppliedSentAt = 0;
    this.lastRevision = -1;
    this.lastHostId = "";
    this.lastSentAtServerMs = 0;
    this.hostOffline = false;
    this.latestRoom = null;
    this.switching = false;
    this.control.stop(); // no session → no local control events
  }

  /** Resolve the session code over REST, then open the socket as a guest. */
  async join(code) {
    this.leave("Rejoining");
    const resolved = await resolveCode(this.settings, code);
    this.resetState();
    this.sessionId = resolved.sessionId;
    this.client = new TogetherClient({
      onWelcome: (welcome) => this.onWelcome(welcome),
      onRoomState: (state) => this.onRoomState(state),
      onHostOffline: (event) => this.onHostOffline(event),
      onHostOnline: () => this.onHostOnline(),
      onReconnecting: (event) => this.onReconnecting(event),
      onNotice: (notice) => this.notify(notice.kind, notice.text),
      onStopped: (reason) => this.onStopped(reason),
    });
    this.client.connect({
      wsUrl: resolved.wsUrl,
      sessionId: resolved.sessionId,
      sessionKey: resolved.guestKey,
      displayName: this.settings.displayName || "Guest",
      token: this.settings.bearerToken,
    });
    this.control.start();
  }

  leave(reason = "Left session") {
    const client = this.client;
    // Clear local state first so the close callback's onStopped is a no-op
    // for intentional leaves (it only reports kick/ban/server-initiated stops).
    this.client = null;
    this.resetState();
    if (client) client.leave(reason);
  }

  onWelcome(welcome) {
    // A reconnect keeps lastRevision/currentTrackId so an unchanged room does
    // not force a reload or hard seek: the guest freewheeled through the
    // outage and re-syncs on the next state via drift/soft correction.
    const pending = welcome.isPending ? " — waiting for host approval" : "";
    this.notify("info", `Joined session${pending}`);
  }

  onHostOffline(event) {
    this.hostOffline = true;
    const seconds = Math.max(1, Math.round((event?.graceMs ?? 150000) / 1000));
    this.notify("info", `Host connection lost — continuing playback for up to ${seconds}s`);
  }

  onHostOnline() {
    this.hostOffline = false;
    this.notify("info", "Host reconnected");
  }

  onReconnecting(event) {
    if (this.hostOffline) return; // host-side outage already has its own notice
    const seconds = Math.max(1, Math.round((event.graceDeadlineMs - Date.now()) / 1000));
    this.notify("info", `Reconnecting to relay… (${seconds}s grace left)`);
  }

  onStopped(reason) {
    if (this.sessionId !== null) {
      this.client = null;
      this.resetState();
      this.notify("error", reason);
    }
  }

  onRoomState(state) {
    // Latest-wins: while an async switch/resolve is in flight only the newest
    // snapshot is kept and re-planned; stale frames never queue up.
    this.latestRoom = state;
    if (this.switching) return; // re-planned when the switch completes
    this.process(state, false);
  }

  process(room, force) {
    // Pending-control guard first: a state that does not yet reflect a sent
    // control must not be applied or it reverts the user's action.
    if (!this.control.consumePending(room, Date.now())) return;
    const local = player.snapshot();
    const nowMs = Date.now();
    const plan = planApply({
      room,
      local,
      currentTrackId: this.currentTrackId,
      resolution: this.resolution,
      lastAppliedSentAt: this.lastAppliedSentAt,
      lastRevision: this.lastRevision,
      lastHostId: this.lastHostId,
      lastSentAtServerMs: this.lastSentAtServerMs,
      clock: this.client?.clock?.snapshot() ?? null,
      nowMs,
      canAdjustSpeed: player.supportsSpeed(),
      force,
    });
    if (plan.stale) return;
    this.recordApplied(room);
    for (const op of plan.ops) {
      this.execute(op);
    }
  }

  recordApplied(room) {
    this.lastAppliedSentAt = Math.max(this.lastAppliedSentAt, room.sentAtElapsedRealtimeMs ?? 0);
    const revision = room.revision ?? 0;
    const hostId = room.hostId ?? "";
    const sentAtServerMs = room.sentAtServerMs ?? 0;
    if (revision > 0) {
      if (revision > this.lastRevision || hostId !== this.lastHostId) {
        this.lastRevision = revision;
        this.lastSentAtServerMs = sentAtServerMs;
      } else if (revision === this.lastRevision) {
        this.lastSentAtServerMs = Math.max(this.lastSentAtServerMs, sentAtServerMs);
      }
    } else {
      this.lastRevision = 0;
    }
    this.lastHostId = hostId;
  }

  execute(op) {
    switch (op.op) {
      case "resolve":
        this.executeResolve(op.track).catch((error) => this.notify("error", error.message));
        break;
      case "switchTrack":
        this.executeSwitch(op).catch((error) => {
          this.switching = false;
          this.notify("error", `Switch failed: ${error.message}`);
          this.replan();
        });
        break;
      case "seek":
        this.control.remote(() => player.seekMs(op.targetMs));
        break;
      case "play":
        this.control.remote(() => player.play(), { isPlaying: true });
        break;
      case "pause":
        this.control.remote(() => player.pause(), { isPlaying: false });
        break;
      case "setSpeed":
        if (player.supportsSpeed()) {
          this.control.remote(() => player.setSpeed(op.speed));
        }
        break;
      case "resetSpeed":
        if (player.supportsSpeed()) {
          this.control.remote(() => player.setSpeed(1));
        }
        break;
      default:
        break;
    }
  }

  async executeResolve(track) {
    this.resolution = { trackId: track.id, state: "pending", uri: null };
    const stillCurrent = () =>
      this.resolution.trackId === track.id && this.resolution.state === "pending";
    try {
      const result = await resolveTrack(track, this.notify);
      // The room may have moved on while we searched: a newer resolution owns
      // the slot now — discard this result (resolveTrack already cached it).
      if (!stillCurrent()) return;
      this.resolution = { trackId: track.id, state: "resolved", uri: result.uri };
      this.notify("info", `Matched: ${track.title}${result.cached ? "" : " (searched)"}`);
    } catch (error) {
      if (!stillCurrent()) return;
      // Explicit unresolved state — the host keeps playing; this guest stays
      // put and says so (never a silent desync, YUMA_RULES §1.2).
      this.resolution = { trackId: track.id, state: "failed", uri: null };
      this.notify("error", error.message);
      return;
    }
    this.replan();
  }

  async executeSwitch(op) {
    this.switching = true;
    // The songchange from playUri lands mid-await: keep the echo depth open
    // across the whole load so the switch is never reported as a user skip.
    this.control.beginRemote({ uri: op.uri, isPlaying: op.shouldPlay });
    try {
      // Already on the target uri (user was playing it, or a retry): no
      // songchange will fire, so skip the load wait and go straight to sync.
      if (player.snapshot().uri !== op.uri) {
        // Attach the songchange waiter before issuing the load so a fast
        // event cannot slip past the listener.
        const loadedPromise = player.waitForTrack(op.uri);
        player.playUri(op.uri);
        const loaded = await loadedPromise;
        if (!loaded) {
          this.resolution = { trackId: op.trackId, state: "failed", uri: op.uri };
          this.notify("error", "Track failed to load in Spotify");
          return;
        }
      }
      player.seekMs(op.targetMs);
      if (!op.shouldPlay) player.pause();
      this.currentTrackId = op.trackId;
    } finally {
      this.control.endRemote();
      this.switching = false;
    }
    this.replan();
  }

  /** Re-plan against the newest state after async work (force: same sentAt is not stale). */
  replan() {
    if (this.latestRoom && this.sessionId !== null && !this.switching) {
      this.process(this.latestRoom, true);
    }
  }
}
