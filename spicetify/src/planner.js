/*
 * YumaPlayer (2026) | GPL-3.0 License | Contributors: see git history
 *
 * Pure guest apply-loop planner — the decision half of the room-state →
 * Spotify-player pipeline (same planner/executor split as :together's
 * TogetherGuestPlaybackPlanner). Protocol v2 splits intent changes
 * (revision bumps → hard sync points) from progress heartbeats (same
 * revision → deadband / soft speed nudge / rare hard seek). No Spotify or
 * network access here; guest.js executes the returned ops. Covered by
 * test/planner.test.js.
 */
import { driftAction, isDiscontinuity, isStaleState, targetPositionMs, PAUSED_SEEK_THRESHOLD_MS } from "./sync.js";

/** Host paused within this margin of the track end: the track is finished. */
const TRACK_END_MARGIN_MS = 1500;

/**
 * @typedef {object} Resolution
 * @property {string|null} trackId room track id the state refers to
 * @property {"idle"|"pending"|"resolved"|"failed"} state
 * @property {string|null} uri Spotify uri once resolved
 */

/**
 * Plan the operations that reconcile local playback with one room state.
 *
 * @param {object} args
 * @param {object} args.room TogetherRoomState (already session-filtered)
 * @param {{uri: string|null, isPlaying: boolean, progressMs: number, isBuffering?: boolean, playbackRate?: number}} args.local Spotify player snapshot
 * @param {string|null} args.currentTrackId room track id currently applied locally
 * @param {Resolution} args.resolution resolution lifecycle keyed by room track id
 * @param {number} args.lastAppliedSentAt sentAt of the last applied state
 * @param {number} [args.lastRevision] last applied host revision (-1 = none)
 * @param {string} [args.lastHostId] host id of the last applied state
 * @param {number} [args.lastSentAtServerMs] relay timestamp of the last applied state
 * @param {{estimatedOffsetMs: number, hasSample: boolean}|null} [args.clock] relay clock snapshot
 * @param {number} [args.nowMs] local monotonic clock ms
 * @param {boolean} [args.canAdjustSpeed] player supports playback-rate nudges
 * @param {boolean} [args.force] apply even if stale (first state / re-plan after async work)
 * @returns {{ops: object[], stale: boolean, targetMs: number, discontinuity: boolean}}
 */
export function planApply({
  room,
  local,
  currentTrackId,
  resolution,
  lastAppliedSentAt = 0,
  lastRevision = 0,
  lastHostId = "",
  lastSentAtServerMs = 0,
  clock = null,
  nowMs = Date.now(),
  canAdjustSpeed = true,
  force = false,
}) {
  const stale = isStaleState(room, {
    lastRevision,
    lastHostId,
    lastSentAtServerMs,
    lastSentAtElapsedRealtimeMs: lastAppliedSentAt,
    force,
  });
  const targetMs = targetPositionMs(room, clock, nowMs);
  if (stale) return { ops: [], stale: true, targetMs, discontinuity: false };

  const track = room.queue?.[room.currentIndex];
  if (!track) return { ops: [], stale: false, targetMs, discontinuity: false };

  const discontinuity = isDiscontinuity(room, lastRevision, lastHostId, force);

  // Host sits paused at the track end (playlist over): never restart it —
  // that would loop against Spotify's own auto-advance. Pause only the room's
  // own track; a locally diverged track is the user's business.
  const trackDurMs = track.durationSec > 0 ? track.durationSec * 1000 : 0;
  if (!room.isPlaying && trackDurMs > 0 && targetMs >= trackDurMs - TRACK_END_MARGIN_MS) {
    const ourTrackPlaying = resolution.trackId === track.id && local.uri === resolution.uri && local.isPlaying;
    return { ops: ourTrackPlaying ? [{ op: "pause" }] : [], stale: false, targetMs, discontinuity };
  }

  // "Applied" means the room's current track is what is loaded locally:
  // same id, resolved for that id, and the player actually holds that uri
  // (covers both a fresh join and the local user playing something else).
  const resolutionForTrack = resolution.trackId === track.id ? resolution.state : "idle";
  const applied =
    track.id === currentTrackId && resolutionForTrack === "resolved" && local.uri === resolution.uri;

  if (!applied) {
    // pending: resolution in flight. failed: already attempted for this id —
    // guest.js notified when it failed; never retry the same track silently.
    if (resolutionForTrack === "pending" || resolutionForTrack === "failed") {
      return { ops: [], stale: false, targetMs, discontinuity };
    }
    if (resolutionForTrack === "resolved") {
      return {
        ops: [{ op: "switchTrack", trackId: track.id, uri: resolution.uri, targetMs, shouldPlay: room.isPlaying }],
        stale: false,
        targetMs,
        discontinuity,
      };
    }
    return { ops: [{ op: "resolve", track }], stale: false, targetMs, discontinuity };
  }

  // Applied: reconcile drift first, then play/pause state.
  const ops = [];
  const playStateChanged = room.isPlaying !== local.isPlaying;
  if (discontinuity) {
    // Hard sync point: seek when the intent change moved us, play/pause change
    // always lands. A revision bump with no position gap and no state flip
    // (e.g. repeat/shuffle change) stays silent.
    if (Math.abs(local.progressMs - targetMs) > PAUSED_SEEK_THRESHOLD_MS) {
      ops.push({ op: "seek", targetMs });
    }
    if (playStateChanged) ops.push({ op: room.isPlaying ? "play" : "pause" });
    return { ops, stale: false, targetMs, discontinuity };
  }

  if (playStateChanged) {
    ops.push({ op: room.isPlaying ? "play" : "pause" });
  }
  if (!playStateChanged) {
    const action = driftAction(
      local.progressMs,
      targetMs,
      room.isPlaying,
      canAdjustSpeed,
      local.isBuffering === true,
    );
    if (action.kind === "seek") {
      ops.push({ op: "seek", targetMs: action.targetMs });
    } else if (action.kind === "speed") {
      ops.push({ op: "setSpeed", speed: action.speed });
    } else if (action.kind === "reset") {
      if (canAdjustSpeed && Math.abs((local.playbackRate ?? 1) - 1) > 0.0001) {
        ops.push({ op: "resetSpeed" });
      }
    }
  }
  return { ops, stale: false, targetMs, discontinuity };
}
