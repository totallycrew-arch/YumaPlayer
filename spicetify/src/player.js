/*
 * YumaPlayer (2026) | GPL-3.0 License | Contributors: see git history
 *
 * Thin adapter over Spicetify.Player (verified against the installed
 * spicetify 2.46.7 wrapper): seek takes integer milliseconds (a non-integer
 * 0..1 value would be treated as a fraction), getProgress/getDuration are ms,
 * playUri delegates to PlayerAPI.play({uri}).
 */

/** Current playback snapshot for the planner. */
export function snapshot() {
  return {
    uri: getUri(),
    isPlaying: isPlaying(),
    progressMs: getProgress(),
    durationMs: getDuration(),
    isBuffering: isBuffering(),
    playbackRate: getPlaybackRate(),
  };
}

/** True while Spotify is filling its buffer (sync corrections pause meanwhile). */
export function isBuffering() {
  const data = Spicetify.Player.data;
  return Boolean(data?.isBuffering ?? data?.buffering ?? false);
}

/**
 * Spotify desktop 2.46.7 exposes no verified playback-rate control, so guests
 * use the seek-only fallback (hard seeks only on large drift).
 */
export function supportsSpeed() {
  return false;
}

export function getPlaybackRate() {
  return 1;
}

export function setSpeed(_rate) {
  // Seek-only fallback: intentionally a no-op.
}

// Adapter surface for GuestControl (kept Spicetify-facing in this one module,
// the extension's single player boundary per the plan's risk table).

export function isPlaying() {
  return Spicetify.Player.isPlaying();
}

export function getUri() {
  return Spicetify.Player.data?.item?.uri ?? null;
}

export function getProgress() {
  return Spicetify.Player.getProgress();
}

export function getDuration() {
  return Spicetify.Player.getDuration();
}

export function onEvent(type, handler) {
  Spicetify.Player.addEventListener(type, handler);
}

export function offEvent(type, handler) {
  Spicetify.Player.removeEventListener(type, handler);
}

export function playUri(uri) {
  return Spicetify.Player.playUri(uri);
}

export function pause() {
  Spicetify.Player.pause();
}

export function play() {
  Spicetify.Player.play();
}

/** Seek to an absolute position. Always passes an integer → milliseconds. */
export function seekMs(positionMs) {
  Spicetify.Player.seek(Math.max(0, Math.round(positionMs)));
}

/**
 * Live queue for the host broadcast: played history, current track and
 * everything up next, each as {uri, uid, metadata} (Spicetify.Queue wraps
 * every entry in a contextTrack — verified against spicetify 2.46.7).
 */
export function queueSnapshot() {
  const shape = (item) => {
    const track = item?.contextTrack;
    return track ? { uri: track.uri ?? "", uid: track.uid ?? "", metadata: track.metadata ?? {} } : null;
  };
  const queue = Spicetify.Queue;
  return {
    prev: (queue.prevTracks ?? []).map(shape).filter(Boolean),
    current: shape(queue.track),
    next: (queue.nextTracks ?? []).map(shape).filter(Boolean),
  };
}

/** Repeat number in Spotify semantics (0 off / 1 all / 2 one). */
export function getRepeat() {
  return Spicetify.Player.getRepeat();
}

export function setRepeat(mode) {
  Spicetify.Player.setRepeat(mode);
}

export function getShuffle() {
  return Spicetify.Player.getShuffle();
}

export function setShuffle(enabled) {
  Spicetify.Player.setShuffle(enabled);
}

export function next() {
  Spicetify.Player.next();
}

export function back() {
  Spicetify.Player.back();
}

/**
 * Jump the queue to a specific entry (uid makes history jumps work — a
 * uri-only string is a verified no-op). Resolves when the skip lands.
 */
export function skipToTrack(uri, uid) {
  return Spicetify.Platform.PlayerAPI.skipTo({ uri, uid });
}

/**
 * Insert a uri at a deterministic queue position: "next" = right after the
 * current track (Android AddTrackMode.PLAY_NEXT), "end" = after the last
 * queued item (ADD_TO_QUEUE). Verified against spicetify 2.46.7: anchored
 * insertIntoQueue hits both spots exactly, while single-item
 * playAsNextInQueue is a no-op and addToQueue lands by queue-provider
 * bookkeeping. An empty tail has only one spot, so append there directly.
 */
export function insertIntoQueue(uri, placement) {
  const next = Spicetify.Queue.nextTracks ?? [];
  const track = { uri };
  if (next.length === 0) return Spicetify.Platform.PlayerAPI.addToQueue([track]);
  const anchor = placement === "next" ? next[0].contextTrack : next[next.length - 1].contextTrack;
  const position = placement === "next" ? { before: anchor } : { after: anchor };
  return Spicetify.Platform.PlayerAPI.insertIntoQueue([track], position);
}

/**
 * Wait until the player reports a songchange to [uri].
 * @returns {Promise<boolean>} true when the track loaded, false on timeout
 */
export function waitForTrack(uri, timeoutMs = 4000) {
  return new Promise((resolve) => {
    let settled = false;
    const done = (loaded) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      Spicetify.Player.removeEventListener("songchange", handler);
      resolve(loaded);
    };
    const handler = (event) => {
      if (event?.data?.item?.uri === uri) done(true);
    };
    const timer = setTimeout(() => done(false), timeoutMs);
    Spicetify.Player.addEventListener("songchange", handler);
  });
}
