/*
 * YumaPlayer (2026) | GPL-3.0 License | Contributors: see git history
 *
 * Guest sync decisions ported from :together's TogetherPlaybackSync
 * (source of truth: together/src/main/kotlin/.../TogetherPlaybackSync.kt).
 * The extension is always an online-session client, so only the online paths
 * exist here — LAN constants stay in the Kotlin original. Pure logic; covered
 * by test/sync.test.js.
 */

/** Estimated relay delivery latency added to a playing host's position. */
export const ONLINE_DELIVERY_MS = 350;
/** Drift above this while playing triggers a corrective seek (online). */
export const PLAYING_SEEK_THRESHOLD_MS = 1200;
/** Drift above this while paused triggers a corrective seek. */
export const PAUSED_SEEK_THRESHOLD_MS = 150;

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
 * Position the guest should be at for this room state. Online sessions use a
 * fixed delivery-age estimate instead of clock synchronisation.
 */
export function targetPositionMs(state) {
  const base = Math.max(state.positionMs, 0);
  if (!state.isPlaying) return base;
  return base + ONLINE_DELIVERY_MS;
}

/** Whether local playback drifted far enough from [targetPositionMs] to seek. */
export function shouldSeekForDrift(currentPositionMs, targetMs, isPlaying) {
  const threshold = isPlaying ? PLAYING_SEEK_THRESHOLD_MS : PAUSED_SEEK_THRESHOLD_MS;
  return Math.abs(currentPositionMs - targetMs) > threshold;
}
