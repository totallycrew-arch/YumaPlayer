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
  };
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
