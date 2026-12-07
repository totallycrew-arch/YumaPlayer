/*
 * YumaPlayer (2026) | GPL-3.0 License | Contributors: see git history
 *
 * Global pacing for Spotify search requests. The Web API rate-limit bucket
 * is shared with the Spotify client's own api.spotify.com traffic, and the
 * Cosmos proxy does not expose Retry-After — so searches are spaced by a
 * fixed minimum interval, and a 429 arms a growing global cooldown that
 * every search waits out (reset once a search succeeds).
 */

export const DEFAULT_MIN_INTERVAL_MS = 1000;
export const DEFAULT_COOLDOWNS_MS = [15000, 45000];

/**
 * @param {{minIntervalMs?: number, cooldowns?: number[]}} [options]
 * @returns {{
 *   delayFor: (now: number) => number,
 *   markStarted: (now: number) => void,
 *   penalize: (now: number) => number,
 *   reset: () => void,
 * }}
 */
export function createRateLimiter({
  minIntervalMs = DEFAULT_MIN_INTERVAL_MS,
  cooldowns = DEFAULT_COOLDOWNS_MS,
} = {}) {
  let nextSearchAt = 0;
  let cooldownUntil = 0;
  let consecutiveRateLimits = 0;

  return {
    /** Milliseconds the next search must still wait (0 = run now). */
    delayFor(now) {
      return Math.max(0, nextSearchAt - now, cooldownUntil - now);
    },
    /** Record that a search is starting (arms the min-interval clock). */
    markStarted(now) {
      nextSearchAt = now + minIntervalMs;
    },
    /** Apply a 429: arms the next cooldown and returns its length. */
    penalize(now) {
      const cooldown = cooldowns[Math.min(consecutiveRateLimits, cooldowns.length - 1)];
      consecutiveRateLimits += 1;
      cooldownUntil = Math.max(cooldownUntil, now + cooldown);
      return cooldown;
    },
    /** A search that was not rate-limited ends the failure streak. */
    reset() {
      consecutiveRateLimits = 0;
    },
  };
}
