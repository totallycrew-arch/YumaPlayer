/*
 * YumaPlayer (2026) | GPL-3.0 License | Contributors: see git history
 *
 * Pure guest-control logic: action builders, echo suppression, send dedupe,
 * the pending-control guard and auto-advance detection — the JS counterpart
 * of TogetherPlaybackEchoPolicy + requestTogetherControl + the pending guard
 * at the top of ServiceTogetherCoordinator.applyRemoteRoomState (ADR-017:
 * :together stays the specification). No Spotify or network access here;
 * guestcontrol.js owns the event wiring, guest.js owns the session. Covered
 * by test/control.test.js.
 */

/** Identical actions inside this window are one user gesture (Android: 350ms). */
export const DEDUPE_WINDOW_MS = 350;
/** Echo window around our own room-state applies (Android: 700ms). */
export const ECHO_SUPPRESSION_MS = 700;
/** Online round-trip budget for a sent control before applies resume (Android: 5000ms). */
export const PENDING_TIMEOUT_MS = 5000;
/** Track-change pendings older than this announce failure when they expire (Android: 1200ms). */
export const TRACK_CHANGE_NOTICE_MS = 1200;
/** Previous track ended inside this margin → Spotify advanced itself, not the user. */
export const AUTO_ADVANCE_MARGIN_MS = 1500;
/** The same notice key inside this window is dropped (Android showTogetherNotice). */
export const NOTICE_DEBOUNCE_MS = 1200;

/** Play/pause action for the current local playback state. */
export function buildPlayPauseAction(isPlaying) {
  return { type: isPlaying ? "play" : "pause" };
}

/**
 * Skip-to-track action. positionMs is always written (TogetherJson
 * encodeDefaults = true serializes the Kotlin default 0L too).
 */
export function buildSeekToTrackAction(trackId, positionMs) {
  return { type: "seek_to_track", trackId, positionMs: Math.max(0, Math.round(positionMs)) };
}

/**
 * Echo check for a play/pause event: our own apply (depth > 0), or an event
 * inside the post-apply window whose value equals what we just applied.
 * A user action that disagrees with the last apply inside the window still
 * counts as local — the value match is what makes that safe.
 * @param {{applying: boolean, suppressUntilMs: number, lastRemoteIsPlaying: boolean|null}} echo
 */
export function isPlayPauseEcho(echo, isPlaying, nowMs) {
  if (echo.applying) return true;
  return nowMs < echo.suppressUntilMs && echo.lastRemoteIsPlaying !== null && echo.lastRemoteIsPlaying === isPlaying;
}

/**
 * Echo check for a track change. Android compares the applied queue index;
 * a desktop guest has no room-index identity for its local player, so the
 * applied uri plays that role here.
 * @param {{applying: boolean, suppressUntilMs: number, lastRemoteUri: string|null}} echo
 */
export function isTrackChangeEcho(echo, uri, nowMs) {
  if (echo.applying) return true;
  return nowMs < echo.suppressUntilMs && echo.lastRemoteUri !== null && echo.lastRemoteUri === uri;
}

/**
 * Drop an action identical to one sent within DEDUPE_WINDOW_MS (Android's
 * `lastAction == action && now - lastAt < 350`).
 * @param {{action: object, atMs: number}|null} lastSent
 */
export function dedupeAllows(action, lastSent, nowMs) {
  if (!lastSent || nowMs - lastSent.atMs >= DEDUPE_WINDOW_MS) return true;
  return JSON.stringify(lastSent.action) !== JSON.stringify(action);
}

/**
 * Decide how an incoming room state interacts with a control we sent.
 * Mirrors applyRemoteRoomState's pending block: while the host has not
 * reflected the control yet, applying the state would revert the user's
 * action — skip it; once it matches (or the budget expires) applies resume.
 * Force-replans do NOT clear a pending here (unlike Android): our force
 * only defeats staleness after async work, and clearing would reintroduce
 * the fight-back this guard exists to stop.
 * @param {{desiredIsPlaying?: boolean, desiredTrackId?: string, requestedAtMs: number, expiresAtMs: number}|null} pending
 * @param {object} room TogetherRoomState
 * @returns {{action: "proceed"|"skip"|"clear", notice: string|null}}
 */
export function evaluatePending(pending, room, nowMs) {
  if (!pending) return { action: "proceed", notice: null };
  const track = room.queue?.[room.currentIndex];
  const mismatch =
    (pending.desiredIsPlaying !== undefined && room.isPlaying !== pending.desiredIsPlaying) ||
    (pending.desiredTrackId !== undefined && track?.id !== pending.desiredTrackId);
  if (nowMs >= pending.expiresAtMs) {
    const announce =
      pending.desiredTrackId !== undefined &&
      nowMs - pending.requestedAtMs >= TRACK_CHANGE_NOTICE_MS &&
      mismatch;
    return { action: "clear", notice: announce ? "Host didn't follow the track change" : null };
  }
  return mismatch ? { action: "skip", notice: null } : { action: "clear", notice: null };
}

/**
 * True when the previous track's last known position sits at its end: only
 * Spotify's own advance gets there without a user action — a skip never does,
 * so auto-advances must not be echoed to the host as skip requests. Unknown
 * progress (no onprogress since that track loaded) counts as a user action:
 * auto-advance requires playback, and playback produces onprogress.
 * @param {{uri: string, positionMs: number, durationMs: number}|null} lastProgress
 * @param {string|null} previousUri uri playing before the songchange
 */
export function isAutoAdvance(lastProgress, previousUri) {
  if (!lastProgress || lastProgress.uri !== previousUri) return false;
  const { positionMs, durationMs } = lastProgress;
  return durationMs > 0 && positionMs >= durationMs - AUTO_ADVANCE_MARGIN_MS;
}

/**
 * Map a locally played uri to a room track id through the persisted match
 * cache — but only when that id is in the current room queue: the cache
 * outlives rooms, and the host silently ignores ids it does not know
 * (applyHostControl SeekToTrack: indexOfFirst < 0 → no-op).
 * @param {Record<string, string>} cache trackId → spotify uri
 * @param {object[]} queue room queue
 * @returns {string|null}
 */
export function trackIdForUri(cache, uri, queue) {
  if (!uri || !queue?.length) return null;
  for (const [trackId, cachedUri] of Object.entries(cache)) {
    if (cachedUri === uri && queue.some((track) => track.id === trackId)) return trackId;
  }
  return null;
}
