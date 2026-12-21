/*
 * YumaPlayer (2026) | GPL-3.0 License | Contributors: see git history
 *
 * Host session coordinator (ADR-017 T2): creates the relay session, runs the
 * host socket through TogetherClient, broadcasts room state built from the
 * local player every 500ms, applies guest control/add requests that pass the
 * room-settings gates, and drives join approvals and kicks — the impure half
 * of the hoststate/HostSession split (mirrors TogetherOnlineHost +
 * MusicServiceTogether's broadcast loop). Pure logic lives in hoststate.js;
 * this file is event wiring and player calls.
 */
import { createSession } from "./api.js";
import { TogetherClient } from "./client.js";
import {
  HOST_POLL_INTERVAL_MS,
  HostRevisionTracker,
  IDLE_BROADCAST_INTERVAL_MS,
  buildParticipants,
  buildRoomState,
  directSpotifyUri,
  guestAddEnabled,
  guestControlEnabled,
  mapControlAction,
  noteActor,
  playbackSample,
} from "./hoststate.js";
import * as player from "./player.js";
import { buildJoinDecision, buildKick, buildRoomStateMessage } from "./protocol.js";
import { resolveTrack } from "./resolver.js";

export class HostSession {
  /**
   * @param {{serverUrl: string, bearerToken: string, displayName: string}} settings
   * @param {(kind: "info"|"error", text: string) => void} notify
   */
  constructor(settings, notify) {
    this.settings = settings;
    this.notify = notify;
    this.client = null;
    this.resetState();
  }

  get active() {
    return this.sessionId !== null;
  }

  resetState() {
    this.sessionId = null;
    this.code = null;
    this.roomSettings = null;
    this.myParticipantId = null;
    this.guests = new Map(); // participantId → {id, name, isPending}
    this.actor = null;
    this.revisionTracker = new HostRevisionTracker();
    this.lastBroadcastRevision = 0;
    this.lastBroadcastSignature = "";
    this.lastBroadcastAtMs = 0;
    this.stopBroadcast();
  }

  /** POST /v1/together/sessions, then open the socket with the host key. */
  async create({ requireHostApprovalToJoin = false, allowGuestsToAddTracks = true, allowGuestsToControlPlayback = false } = {}) {
    this.end();
    const created = await createSession(this.settings, this.settings.displayName || "Host", {
      allowGuestsToAddTracks,
      allowGuestsToControlPlayback,
      requireHostApprovalToJoin,
    });
    this.sessionId = created.sessionId;
    this.code = created.code;
    this.roomSettings = { ...created.settings };
    this.client = new TogetherClient({
      onWelcome: (welcome) => this.onWelcome(welcome),
      onJoinRequest: (participant) => this.onJoinRequest(participant),
      onControlRequest: (request) => this.onControlRequest(request),
      onAddTrackRequest: (request) => this.onAddTrackRequest(request),
      onParticipantJoined: (participant) => this.onParticipantJoined(participant),
      onParticipantLeft: (participantId) => this.onParticipantLeft(participantId),
      onNotice: (notice) => this.notify(notice.kind, notice.text),
      onStopped: (reason) => this.onStopped(reason),
    });
    this.client.connect({
      wsUrl: created.wsUrl,
      sessionId: created.sessionId,
      sessionKey: created.hostKey,
      displayName: this.settings.displayName || "Host",
      token: this.settings.bearerToken,
    });
  }

  /** Terminal teardown (end of session / relay dropped us). */
  end(reason = "Session ended") {
    const client = this.client;
    this.client = null;
    this.resetState(); // sessionId null → onStopped below is a no-op
    if (client) client.close(reason);
  }

  onWelcome(welcome) {
    this.myParticipantId = welcome.participantId;
    this.roomSettings = { ...welcome.settings };
    this.startBroadcast(); // also re-arms after a reconnect welcome
    this.notify("info", `Hosting session ${this.code}`);
  }

  onStopped(reason) {
    if (this.sessionId === null) return; // intentional end already reset state
    this.end();
    this.notify("error", reason);
  }

  // ---- broadcast loop ----

  startBroadcast() {
    this.stopBroadcast();
    this.sampleAndBroadcast(true);
    this.broadcastTimer = setInterval(() => this.sampleAndBroadcast(false), HOST_POLL_INTERVAL_MS);
  }

  stopBroadcast() {
    if (this.broadcastTimer) clearInterval(this.broadcastTimer);
    this.broadcastTimer = null;
  }

  /**
   * Poll the local player every HOST_POLL_INTERVAL_MS: a revision bump or any
   * room-setting/roster change broadcasts immediately; otherwise a progress
   * heartbeat goes out every IDLE_BROADCAST_INTERVAL_MS. The payload stays a
   * bounded queue window and carries relay-synced timestamps.
   */
  sampleAndBroadcast(force) {
    if (!this.client || this.sessionId === null || this.myParticipantId === null) return;
    const now = Date.now();
    const snapshot = player.queueSnapshot();
    const spotifyRepeat = player.getRepeat();
    const shuffleEnabled = player.getShuffle();
    const isPlaying = player.isPlaying();
    const positionMs = player.getProgress();
    const revision = this.revisionTracker.observe(
      playbackSample({ snapshot, spotifyRepeat, shuffleEnabled, isPlaying, positionMs }),
      now,
    );
    const state = buildRoomState({
      sessionId: this.sessionId,
      hostId: this.myParticipantId,
      participants: buildParticipants(this.myParticipantId, this.settings.displayName || "Host", this.guests),
      settings: this.roomSettings,
      snapshot,
      spotifyRepeat,
      shuffleEnabled,
      isPlaying,
      positionMs,
      sentAtMs: now,
      actor: this.actor,
      revision,
      sentAtServerMs: this.client.serverTimeNowMs() ?? 0,
    });
    const signature = JSON.stringify([
      revision,
      state.settings,
      state.participants,
      state.lastActorId,
    ]);
    const due = now - this.lastBroadcastAtMs >= IDLE_BROADCAST_INTERVAL_MS;
    if (!force && revision === this.lastBroadcastRevision && signature === this.lastBroadcastSignature && !due) {
      return;
    }
    // false while the socket reconnects — the next tick retries.
    if (this.client.send(buildRoomStateMessage(state))) {
      this.lastBroadcastRevision = revision;
      this.lastBroadcastSignature = signature;
      this.lastBroadcastAtMs = now;
    }
  }

  broadcast() {
    this.sampleAndBroadcast(true);
  }

  // ---- guest requests ----

  onJoinRequest(participant) {
    if (!participant?.id) return;
    this.guests.set(participant.id, { id: participant.id, name: participant.name || "Guest", isPending: true });
    this.notify("info", `${participant.name || "Someone"} wants to join`);
  }

  onControlRequest(request) {
    if (request.sessionId !== this.sessionId) return;
    if (!guestControlEnabled(this.roomSettings)) {
      console.log(`[yuma-together] host: ${request.action?.type ?? "control"} blocked (control disabled)`);
      return;
    }
    this.actor = noteActor(request.participantId, Date.now());
    const snapshot = player.queueSnapshot();
    const op = mapControlAction(request.action, snapshot, player.isPlaying());
    if (!op) return; // unknown action or id/index the host does not hold
    console.log(`[yuma-together] host: control ${request.action.type} from ${request.participantId} -> ${op.op}`);
    this.execute(op);
  }

  execute(op) {
    switch (op.op) {
      case "play":
        player.play();
        break;
      case "pause":
        player.pause();
        break;
      case "seek":
        player.seekMs(op.positionMs);
        break;
      case "next":
        player.next();
        player.play(); // Android skip_next sets playWhenReady = true
        break;
      case "back":
        player.back();
        player.play();
        break;
      case "setRepeat":
        player.setRepeat(op.repeat);
        break;
      case "setShuffle":
        player.setShuffle(op.shuffle);
        break;
      case "jump":
        this.executeJump(op);
        break;
      default:
        break;
    }
  }

  /** skipTo lands on the target (auto-playing), then apply room position/state. */
  async executeJump(op) {
    try {
      if (player.getUri() !== op.uri) {
        const loaded = player.waitForTrack(op.uri);
        player.skipToTrack(op.uri, op.uid);
        if (!(await loaded)) {
          this.notify("error", "Guest skip did not load in Spotify");
          return;
        }
      }
      player.seekMs(op.positionMs);
      if (!op.shouldPlay) player.pause();
    } catch (error) {
      this.notify("error", `Guest control failed: ${error.message}`);
    }
  }

  onAddTrackRequest(request) {
    if (request.sessionId !== this.sessionId) return;
    if (!guestAddEnabled(this.roomSettings)) {
      console.log(`[yuma-together] host: add blocked (adding disabled)`);
      return;
    }
    this.actor = noteActor(request.participantId, Date.now());
    this.applyAddTrack(request).catch((error) => this.notify("error", error.message));
  }

  async applyAddTrack(request) {
    const track = request.track ?? {};
    const id = typeof track.id === "string" ? track.id.trim() : "";
    if (!id) throw new Error("Guest add carried no track id");
    // PC guests echo the bare room id. Android guests send their local media
    // id: `spotify:<id>` (→ direct uri) or a YouTube id (→ metadata search).
    let uri = directSpotifyUri(id);
    if (!uri) uri = (await resolveTrack(track, this.notify)).uri;
    const playNext = request.mode === "PLAY_NEXT";
    await player.insertIntoQueue(uri, playNext ? "next" : "end");
    console.log(`[yuma-together] host: added ${id} (${playNext ? "play next" : "queue"}) from ${request.participantId}`);
  }

  // ---- roster ----

  onParticipantJoined(participant) {
    if (!participant?.id || participant.id === this.myParticipantId) return;
    // client.js already toasted the join; keep the roster in step instead.
    this.guests.set(participant.id, { id: participant.id, name: participant.name || "Guest", isPending: false });
  }

  onParticipantLeft(participantId) {
    this.guests.delete(participantId);
  }

  /** Approve or decline a pending join (relay re-welcomes or closes them). */
  approve(participantId, approved) {
    const guest = this.guests.get(participantId);
    if (!guest?.isPending) return;
    if (!approved) this.guests.delete(participantId);
    else guest.isPending = false;
    this.client?.send(buildJoinDecision({ sessionId: this.sessionId, participantId, approved }));
  }

  /** Remove a connected guest (relay sends them "Removed by host"). */
  kick(participantId) {
    if (!this.guests.has(participantId)) return;
    this.client?.send(buildKick({ sessionId: this.sessionId, participantId }));
  }

  /** Patch the live room settings; the next broadcast carries them. */
  updateSettings(patch) {
    if (!this.roomSettings) return;
    this.roomSettings = { ...this.roomSettings, ...patch };
  }

  /** Snapshot for the host panel UI. */
  state() {
    if (!this.active) return null;
    return {
      code: this.code,
      settings: { ...(this.roomSettings ?? {}) },
      participants: buildParticipants(this.myParticipantId ?? "", this.settings.displayName || "Host", this.guests),
    };
  }
}
