/*
 * YumaPlayer (2026) | GPL-3.0 License | Contributors: see git history
 *
 * Spotify search queries for room-track resolution. The production-proven
 * query (SpotifyLibraryMutations.resolveSpotifyId — the path that fills
 * SpotifyMatchEntity, whose shape this extension's cache mirrors) is plain
 * free text: raw title, then space-separated artists, never field filters —
 * `track:`/`artist:` filters AND-match and return nothing for YouTube Music
 * metadata. Later attempts strip video/feat noise; that cleaning is ported
 * from SpotifyQueryBuilder.cleanTrackTitle plus YouTube-video suffix
 * patterns the Kotlin side never encounters.
 */

const FEAT_PATTERN = /\(feat\..*?\)/gi;
const FT_PATTERN = /\(ft\..*?\)/gi;
const VIDEO_NOISE_PATTERNS = [
  /\([^)]*official[^)]*(?:video|audio)[^)]*\)/gi,
  /\([^)]*\b(?:lyric|lyrics)\s*video\b[^)]*\)/gi,
  /\([^)]*\b(?:visualizer|lyrics?|mv|m\/v)\b[^)]*\)/gi,
  /\([^)]*\baudio\b[^)]*\)/gi,
];
const BRACKET_PATTERN = /\[.*?\]/g;
const VERSION_NOISE_PATTERNS = [
  /\(.*?remaster.*?\)/gi,
  /\(.*?remix.*?\)/gi,
  /\(.*?live.*?\)/gi,
  /\(.*?version.*?\)/gi,
];
const NON_ALNUM_PATTERN = /[^\p{L}\p{N}\s]/gu;
const MULTI_SPACE_PATTERN = /\s+/g;

/**
 * Strip release/video noise from a title for search. Keeps letters and
 * digits in every script (CJK titles survive); drops parenthetical and
 * bracketed noise (feat. credits, video/lyric/audio suffixes, brackets,
 * remaster/remix/live/version tags).
 * @param {string} title
 * @returns {string}
 */
export function cleanTitleForSearch(title) {
  let cleaned = title;
  for (const pattern of [
    FEAT_PATTERN,
    FT_PATTERN,
    ...VIDEO_NOISE_PATTERNS,
    BRACKET_PATTERN,
    ...VERSION_NOISE_PATTERNS,
  ]) {
    cleaned = cleaned.replace(pattern, "");
  }
  return cleaned.replace(NON_ALNUM_PATTERN, "").replace(MULTI_SPACE_PATTERN, " ").trim();
}

/**
 * Ordered, de-duplicated search queries for a room track. First is exactly
 * the production query; later attempts remove title noise and finally drop
 * the artists entirely (helps when credits are spelled differently).
 * @param {{title: string, artists: string[]}} track
 * @returns {string[]} at least one query unless title and artists are blank
 */
export function buildSearchAttempts(track) {
  const title = (track.title ?? "").trim();
  const artistText = (track.artists ?? [])
    .map((artist) => (artist ?? "").trim())
    .filter((artist) => artist.length > 0)
    .join(" ");
  const cleaned = cleanTitleForSearch(title);
  const join = (...parts) => parts.filter((part) => part.length > 0).join(" ").trim();
  const attempts = [join(title, artistText), join(cleaned, artistText), cleaned];
  return [...new Set(attempts.filter((attempt) => attempt.length > 0))];
}
