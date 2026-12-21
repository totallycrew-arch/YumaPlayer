/*
 * YumaPlayer (2026) | GPL-3.0 License | Contributors: see git history
 *
 * Guest sync decisions ported from :together's TogetherPlaybackSync and
 * TogetherClock (source of truth:
 * together/src/main/kotlin/.../TogetherPlaybackSync.kt). The extension is
 * always an online-session client, so only the online paths exist here — LAN
 * constants stay in the Kotlin original. Pure logic; covered by
 * test/sync.test.js.
 */

/** Fallback delivery age until the first heartbeat_pong settles the clock. */
export const ONLINE_DELIVERY_MS = 350;
/** Upper bound applied to computed delivery age (clock skew / replay guard). */
export const MAX_REMOTE_AGE_MS = 10_000;
/** Drift above this while playing triggers a corrective seek (online). */
export const PLAYING_SEEK_THRESHOLD_MS = 1200;
/** Drift above this while paused triggers a corrective seek. */
export const PAUSED_SEEK_THRESHOLD_MS = 150;
/** Progress drift below this is left untouched. */
export const SOFT_DRIFT_START_MS = 300;
/** Once inside this band a speed nudge is returned to 1.0x. */
export const SOFT_DRIFT_STOP_MS = 150;
/** Above this drift a single hard seek is preferable to a long speed nudge. */
export const HARD_SEEK_THRESHOLD_MS = 3000;
/** Maximum playback-rate change used for gentle catch-up. */
export const MAX_SPEED_NUDGE = 0.03;

/**
 * Drop room states that are not newer than the last applied one
 * (sentAtElapsedRealtimeMs is host-clock, so comparisons are valid remotely).
 */
export function isStaleRoomState(sentAtElapsedRealtimeMs, lastAppliedSentAtElapsedRealtimeMs, force = false) {
  return (
    !force &&
    sentAtElapsedRealtimeMs > 0 &&
    lastAppliedSentAtElapsedRealtimeMs > 0 &&
    sentAtElapsedRealtimeMs <= lastAppliedSentAtElapsedRealtimeMs
  );
}

/**
 * Monotonic-ish clock offset estimator for relay server time, mirroring
 * TogetherClock: keeps the lowest-RTT sample (least queued bias) while the
 * smoothed RTT is exposed for diagnostics.
 */
export class TogetherClock {
  constructor() {
    this.reset();
  }

  reset() {
    this.offsetMs = 0;
    this.rttMs = 0;
    this.bestRttMs = 0;
    this.bestOffsetMs = 0;
    this.hasSample = false;
  }

  onPong(sentAtElapsedMs, receivedAtElapsedMs, serverElapsedMs) {
    const rtt = Math.max(0, receivedAtElapsedMs - sentAtElapsedMs);
    const mid = sentAtElapsedMs + Math.floor(rtt / 2);
    const newOffset = serverElapsedMs - mid;
    const rttAlpha = 0.15;
    this.rttMs = this.hasSample ? this.rttMs + (rtt - this.rttMs) * rttAlpha : rtt;
    this.offsetMs = this.hasSample ? newOffset : newOffset;
    if (!this.hasSample || rtt <= this.bestRttMs) {
      this.bestRttMs = rtt;
      this.bestOffsetMs = newOffset;
    }
    this.hasSample = true;
    return this.snapshot();
  }

  snapshot() {
    return {
      estimatedOffsetMs: Math.trunc(this.hasSample ? this.bestOffsetMs : this.offsetMs),
      estimatedRttMs: Math.round(this.rttMs),
      hasSample: this.hasSample,
    };
  }
}

/**
 * How long ago the host sampled this state, using the relay-server clock when
 * both sides carry v2 timestamps and fall back to the fixed estimate until the
 * clock settles.
 */
export function deliveryAgeMs(state, clockSnapshot, nowMs = Date.now()) {
  const synced = clockSnapshot?.hasSample === true;
  if (state.sentAtServerMs > 0 && synced) {
    const estimatedServerNow = nowMs + clockSnapshot.estimatedOffsetMs;
    return Math.min(Math.max(estimatedServerNow - state.sentAtServerMs, 0), MAX_REMOTE_AGE_MS);
  }
  return ONLINE_DELIVERY_MS;
}

/**
 * Position the guest should be at for this room state. With a synced clock
 * the host's sample age is measured directly, so a stalled or bursty link no
 * longer converts into a position jump.
 */
export function targetPositionMs(state, clockSnapshot = null, nowMs = Date.now()) {
  const base = Math.max(state.positionMs, 0);
  if (!state.isPlaying) return base;
  return base + deliveryAgeMs(state, clockSnapshot, nowMs);
}

/** Whether local playback drifted far enough from [targetPositionMs] to seek. */
export function shouldSeekForDrift(currentPositionMs, targetMs, isPlaying) {
  const threshold = isPlaying ? PLAYING_SEEK_THRESHOLD_MS : PAUSED_SEEK_THRESHOLD_MS;
  return Math.abs(currentPositionMs - targetMs) > threshold;
}

/**
 * Decision for a progress-only snapshot (same host revision):
 *   {kind: "none"}                      inside the deadband
 *   {kind: "reset"}                     close enough to stop nudging (1.0x)
 *   {kind: "speed", speed}              gentle catch-up when capable
 *   {kind: "seek", targetMs}            gap too large to close smoothly
 * Never corrects while paused or buffering.
 */
export function driftAction(currentPositionMs, targetMs, isPlaying, canAdjustSpeed, isBuffering = false) {
  if (!isPlaying || isBuffering) return { kind: "none" };
  const drift = targetMs - currentPositionMs;
  const magnitude = Math.abs(drift);
  if (magnitude >= HARD_SEEK_THRESHOLD_MS) return { kind: "seek", targetMs };
  if (magnitude <= SOFT_DRIFT_STOP_MS) return { kind: "reset" };
  if (magnitude < SOFT_DRIFT_START_MS) return { kind: "none" };
  if (!canAdjustSpeed) return { kind: "none" };
  const sign = drift > 0 ? 1 : -1;
  return { kind: "speed", speed: 1 + sign * MAX_SPEED_NUDGE };
}

/**
 * V2 ordering check: stale when the same host sent an older intent revision,
 * or the same revision with an older server timestamp. Legacy states without
 * a revision fall back to sentAtElapsedRealtimeMs.
 */
export function isStaleState(
  state,
  {
    lastRevision = -1,
    lastHostId = "",
    lastSentAtServerMs = 0,
    lastSentAtElapsedRealtimeMs = 0,
    force = false,
  } = {},
) {
  if (force || lastRevision < 0) return false;
  if ((state.hostId ?? "") !== lastHostId) return false;
  if (lastRevision > 0 && (state.revision ?? 0) > 0) {
    if (state.revision < lastRevision) return true;
    if (state.revision > lastRevision) return false;
    if ((state.sentAtServerMs ?? 0) > 0 && lastSentAtServerMs > 0) {
      return state.sentAtServerMs <= lastSentAtServerMs;
    }
    return isStaleRoomState(state.sentAtElapsedRealtimeMs, lastSentAtElapsedRealtimeMs, false);
  }
  return isStaleRoomState(state.sentAtElapsedRealtimeMs, lastSentAtElapsedRealtimeMs, false);
}

/** True when a state announces an intent discontinuity that must snap immediately. */
export function isDiscontinuity(state, lastRevision, lastHostId, force = false) {
  return (
    force ||
    lastRevision < 0 ||
    (state.hostId ?? "") !== lastHostId ||
    (state.revision ?? 0) <= 0 ||
    state.revision !== lastRevision
  );
}
