/*
 * YumaPlayer (2026) | GPL-3.0 License | Contributors: see git history
 *
 * Spotify search transport: the official desktop client's own GraphQL pipe
 * (pathfinder/v2/query, operation searchTopResultsList). The Web API's
 * v1/search shares one global rate-limit bucket with every api.spotify.com
 * consumer and 429s within minutes (live-measured 7–55s Retry-After, even
 * on a fresh window); the partner endpoint is the one the client itself
 * uses and answered 200 for all captured official traffic. Failures are
 * typed — HTTP status preserved, GraphQL/reason detail surfaced — so an
 * error never reads as an empty result set.
 */

const SEARCH_LIMIT = 50; // itemsV2 mixes tracks/albums/playlists: 50 ≈ 20 track candidates

// The client's registry resolves this operation lazily with the search page
// chunk: on a fresh client the entry is missing until the user opens Search
// once (Request(undefined) then throws a TypeError — the historical
// "Fallback query … not available!" failure). The pinned name + persisted
// query hash (captured live; matches the registry) lets resolution run
// either way; the registry wins when present so a Spotify update's rotated
// hash is picked up automatically.
const PINNED_DEFINITION = Object.freeze({
  name: "searchTopResultsList",
  operation: "query",
  sha256Hash: "dd78eaff943eba629ed70ee25517b9cea0dcaa41193e2592ae2727660b21892c",
});

/** GraphQL messages from a pathfinder error body, if the body carries any. */
function bodyDetail(body) {
  if (!body || typeof body !== "object") return null;
  if (Array.isArray(body.errors)) {
    const messages = body.errors.map((entry) => entry?.message).filter((text) => typeof text === "string" && text);
    if (messages.length > 0) return messages.join("; ");
  }
  if (typeof body.message === "string" && body.message) return body.message;
  return null;
}

/**
 * Normalize a pathfinder failure into a typed Error. Both observed throw
 * shapes are covered: `HttpResponseError` (numeric `status`, empty `message`,
 * parsed `response.body`) and the plain `{reason, name}` client-side
 * fallback failure. The rate limiter keys 429 handling off `.status`.
 * @param {unknown} error
 * @returns {Error & {status?: number}}
 */
export function toSearchError(error) {
  const status = typeof error?.status === "number" ? error.status : null;
  const detail =
    bodyDetail(error?.response?.body) ??
    (typeof error?.reason === "string" && error.reason ? error.reason : null) ??
    (typeof error?.message === "string" && error.message ? error.message : null);
  const prefix = status != null ? `Spotify search failed (HTTP ${status})` : "Spotify search failed";
  const normalized = new Error(detail ? `${prefix}: ${detail}` : prefix);
  if (status != null) normalized.status = status;
  return normalized;
}

/**
 * Map a searchTopResultsList response to scorer candidates
 * (`{uri, name, artists, duration_ms, explicit}` — the contract scorer.pick
 * documents). Only TrackResponseWrappers are candidates: albums and
 * playlists in top results are not playable matches. A shape violation
 * throws — a broken contract must never read as "no results".
 * @param {{data?: object, errors?: Array<{message?: string}>}} response
 * @returns {Array<{uri: string, name: string, artists: Array<{name: string}>, duration_ms: number, explicit: boolean}>}
 * @throws {Error} malformed response or GraphQL errors[] on the payload
 */
export function extractTracks(response) {
  if (Array.isArray(response?.errors) && response.errors.length > 0) {
    const messages = response.errors.map((entry) => entry?.message ?? "unknown error").join("; ");
    throw new Error(`Spotify search failed: ${messages}`);
  }
  const items = response?.data?.searchV2?.topResultsV2?.itemsV2;
  if (!Array.isArray(items)) {
    throw new Error("Malformed Spotify search response (missing searchV2.topResultsV2.itemsV2)");
  }
  const tracks = [];
  for (const entry of items) {
    const item = entry?.item;
    if (item?.__typename !== "TrackResponseWrapper") continue; // albums/playlists are not candidates
    const data = item.data;
    if (typeof data?.uri !== "string" || typeof data?.name !== "string") {
      // A nameless/unaddressed track cannot be scored or played — drop it
      // loudly rather than hand the scorer a candidate it would crash on.
      console.error("[yuma-together] track wrapper without uri/name — skipped");
      continue;
    }
    tracks.push({
      uri: data.uri,
      name: data.name,
      artists: (data.artists?.items ?? [])
        .map((artist) => artist?.profile?.name)
        .filter((name) => typeof name === "string" && name.length > 0)
        .map((name) => ({ name })),
      duration_ms: data.duration?.totalMilliseconds ?? 0,
      explicit: data.contentRating?.label === "EXPLICIT",
    });
  }
  return tracks;
}

/**
 * One search through the official client's GraphQL pipe. The variables are
 * the minimal live-verified set: the official capture's sectionFilters and
 * clientFeatures flags are omitted — clientFeatures would fake a
 * suggestion click we never made, and the reduced set returned the same
 * track candidates when probed.
 * @param {string} query free-text, sent verbatim (no structured filters)
 * @returns {Promise<Array<object>>} scorer candidates; empty only when Spotify genuinely had none
 * @throws {Error} typed failure with HTTP status preserved — never an empty result on error
 */
export async function searchTracks(query) {
  let response;
  try {
    response = await Spicetify.GraphQL.Request(
      Spicetify.GraphQL?.Definitions?.searchTopResultsList ?? PINNED_DEFINITION,
      {
        query,
        limit: SEARCH_LIMIT,
        offset: 0,
        numberOfTopResults: SEARCH_LIMIT,
      },
    );
  } catch (error) {
    const normalized = toSearchError(error);
    console.error("[yuma-together] search request failed:", normalized.message);
    throw normalized;
  }
  return extractTracks(response);
}
