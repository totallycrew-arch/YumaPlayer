/*
 * YumaPlayer (2026) | GPL-3.0 License | Contributors: see git history
 *
 * Room track → Spotify uri resolution: metadata search through the client's
 * own api.spotify.com pipe (CosmosAsync) scored by the ported
 * SpotifySearchScorer gates. Persisted matches mirror the Android app's
 * SpotifyMatchEntity table (LocalStorage instead of Room).
 */
import { pick } from "./scorer.js";

const CACHE_KEY = "yuma-together:match-cache";
const CACHE_MAX_ENTRIES = 400;
const SEARCH_LIMIT = 10;

function loadCache() {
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

function buildQuery(track) {
  const title = track.title.trim();
  const artists = (track.artists ?? []).filter(Boolean);
  if (artists.length === 0) return title;
  const artistTerms = artists.map((artist) => `artist:"${artist.replace(/"/g, "")}"`).join(" ");
  return `track:"${title.replace(/"/g, "")}" ${artistTerms}`;
}

async function searchSpotify(query) {
  const url =
    "https://api.spotify.com/v1/search?type=track&limit=" +
    SEARCH_LIMIT +
    "&q=" +
    encodeURIComponent(query);
  const response = await Spicetify.CosmosAsync.get(url);
  return response?.tracks?.items ?? [];
}

/**
 * Resolve a room track to a Spotify uri.
 * @param {{id: string, title: string, artists: string[], durationSec: number}} track
 * @returns {Promise<{uri: string, cached: boolean, source: string}>}
 * @throws {Error} typed, user-presentable failure reason — never silent
 */
export async function resolveTrack(track) {
  const cache = loadCache();
  const cached = cache[track.id];
  if (cached) return { uri: cached, cached: true, source: "cache" };

  const durationMs = track.durationSec > 0 ? track.durationSec * 1000 : null;
  if (durationMs == null) {
    throw new Error(`No duration for "${track.title}" — cannot verify a match`);
  }

  const query = { artist: (track.artists ?? []).join(", "), title: track.title, durationMs };
  let candidates = await searchSpotify(buildQuery(track));
  if (candidates.length === 0) {
    // Structured query can miss (odd metadata): retry with plain text.
    candidates = await searchSpotify(`${track.title} ${(track.artists ?? []).join(" ")}`.trim());
  }
  if (candidates.length === 0) throw new Error(`No Spotify results for "${track.title}"`);

  const decision = pick(query, candidates);
  if (!decision.accepted) throw new Error(`No safe match for "${track.title}" (${decision.reason})`);

  cache[track.id] = decision.accepted.uri;
  saveCache(cache);
  return { uri: decision.accepted.uri, cached: false, source: "search" };
}
