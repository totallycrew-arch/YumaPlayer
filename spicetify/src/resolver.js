/*
 * YumaPlayer (2026) | GPL-3.0 License | Contributors: see git history
 *
 * Room track → Spotify uri resolution: metadata search through the official
 * client's own GraphQL search pipe (pathfinder.js) scored by the ported
 * SpotifySearchScorer gates. Persisted matches mirror the Android app's
 * SpotifyMatchEntity table (LocalStorage instead of Room).
 */
import { pick } from "./scorer.js";
import { buildSearchAttempts } from "./searchquery.js";
import { createRateLimiter } from "./ratelimit.js";
import { searchTracks } from "./pathfinder.js";

const CACHE_KEY = "yuma-together:match-cache";
const CACHE_MAX_ENTRIES = 400;
const RATE_LIMIT_RETRIES = 2;

const limiter = createRateLimiter();
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * Persisted trackId → uri matches. guestcontrol maps a locally played uri
 * back to a room track id through this (skip control); resolveTrack uses it
 * to skip searches for already-matched tracks.
 */
export function loadCache() {
  try {
    const raw = Spicetify.LocalStorage.get(CACHE_KEY);
    const parsed = raw ? JSON.parse(raw) : {};
    return parsed && typeof parsed === "object" ? parsed : {};
  } catch {
    Spicetify.LocalStorage.remove(CACHE_KEY);
    return {};
  }
}

function saveCache(cache) {
  const entries = Object.entries(cache);
  if (entries.length > CACHE_MAX_ENTRIES) {
    // Object key order is insertion order: drop the oldest matches first.
    for (const staleKey of entries.slice(0, entries.length - CACHE_MAX_ENTRIES).map(([key]) => key)) {
      delete cache[staleKey];
    }
  }
  Spicetify.LocalStorage.set(CACHE_KEY, JSON.stringify(cache));
}

/**
 * Run one search through the global rate limiter: waits out pacing and any
 * active cooldown, and on429 cools down (visible to the user) and retries
 * the same query a bounded number of times before surfacing the failure.
 * @param {string} query
 * @param {(kind: string, text: string) => void} notify
 * @returns {Promise<object[]>}
 */
async function pacedSearch(query, notify) {
  let rateLimitRetries = 0;
  for (;;) {
    const delay = limiter.delayFor(Date.now());
    if (delay > 0) await sleep(delay);
    limiter.markStarted(Date.now());
    try {
      const items = await searchTracks(query);
      limiter.reset();
      return items;
    } catch (error) {
      if (error.status !== 429 || rateLimitRetries >= RATE_LIMIT_RETRIES) throw error;
      rateLimitRetries += 1;
      const cooldownMs = limiter.penalize(Date.now());
      notify("error", `Spotify rate limited — retrying in ${Math.round(cooldownMs / 1000)}s`);
    }
  }
}

/**
 * Resolve a room track to a Spotify uri.
 * @param {{id: string, title: string, artists: string[], durationSec: number}} track
 * @param {(kind: string, text: string) => void} notify rate-limit cooldown channel
 * @returns {Promise<{uri: string, cached: boolean, source: string}>}
 * @throws {Error} typed, user-presentable failure reason — never silent
 */
export async function resolveTrack(track, notify) {
  const cache = loadCache();
  const cached = cache[track.id];
  if (cached) return { uri: cached, cached: true, source: "cache" };

  const durationMs = track.durationSec > 0 ? track.durationSec * 1000 : null;
  if (durationMs == null) {
    throw new Error(`No duration for "${track.title}" — cannot verify a match`);
  }

  const attempts = buildSearchAttempts(track);
  if (attempts.length === 0) {
    throw new Error(`Track ${track.id} has neither title nor artists — nothing to search`);
  }

  const query = { artist: (track.artists ?? []).join(", "), title: track.title, durationMs };
  let sawCandidates = false;
  let lastReason = "";
  let lastAttempt = "";

  // Try each query until the scorer accepts a candidate (mirrors the
  // Kotlin resolver's attempt loop): an empty result moves on, a rejected
  // result set does too — only an accepted match ends the loop.
  for (const attempt of attempts) {
    lastAttempt = attempt;
    const candidates = await pacedSearch(attempt, notify);
    console.log(`[yuma-together] search "${attempt}" -> ${candidates.length} candidates`);
    if (candidates.length === 0) continue;
    sawCandidates = true;
    const decision = pick(query, candidates);
    if (decision.accepted) {
      cache[track.id] = decision.accepted.uri;
      saveCache(cache);
      return { uri: decision.accepted.uri, cached: false, source: "search" };
    }
    lastReason = decision.reason;
  }

  if (!sawCandidates) {
    throw new Error(`No Spotify results for "${track.title}" — tried "${lastAttempt}"`);
  }
  throw new Error(`No safe match for "${track.title}" (${lastReason})`);
}
