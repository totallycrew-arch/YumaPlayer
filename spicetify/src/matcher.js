/*
 * YumaPlayer (2026) | GPL-3.0 License | Contributors: see git history
 *
 * Matching primitives ported 1:1 from spotifycore's TrackMatcher and
 * ArtistMatching (source of truth:
 * spotifycore/src/com/muwmx/yuma/spotify/matching/*.kt). Pure functions with
 * no Spotify runtime dependencies; keep behavior identical to the Kotlin and
 * cover changes in test/matcher.test.js.
 */

const PARENTHETICAL_RE = /\s*[\(\[][^)\]]*[\)\]]/g;
const FEAT_RE = /\s*(feat\.?|ft\.?|featuring)\s+.*/gi;
const ARTIST_SEPARATOR_RE = /\s*[,;&/]\s*|\s+(?:and|&)\s+/gi;
const ARTIST_PART_SEPARATOR_RE = /[,;&/／・|]|\s+(?:feat\.?|ft\.?|and)\s+/gi;
const LETTER_OR_DIGIT_RE = /[^\p{L}\p{N}]/gu;

/** Canonical comparison form of a track title (parens and feat suffixes stripped). */
export function canonicalTitle(title) {
  return title.replace(PARENTHETICAL_RE, "").replace(FEAT_RE, "").toLowerCase().trim();
}

/** Canonical comparison form of an artist credit: lowercased parts, sorted, joined. */
export function canonicalArtist(artist) {
  return artist
    .split(ARTIST_SEPARATOR_RE)
    .map((part) => part.toLowerCase().trim())
    .filter((part) => part.length > 0)
    .sort()
    .join(", ");
}

/** Jaro-Winkler similarity in [0, 1] with the standard 4-char prefix bonus. */
export function jaroWinklerSimilarity(s1, s2) {
  if (s1 === s2) return 1;
  if (s1.length === 0 || s2.length === 0) return 0;
  const jaroScore = jaroSimilarity(s1, s2);
  let prefixLength = 0;
  const limit = Math.min(s1.length, s2.length, 4);
  while (prefixLength < limit && s1[prefixLength] === s2[prefixLength]) prefixLength++;
  return jaroScore + prefixLength * 0.1 * (1 - jaroScore);
}

function jaroSimilarity(s1, s2) {
  const maxDist = Math.floor(Math.max(s1.length, s2.length) / 2) - 1;
  if (maxDist < 0) return s1 === s2 ? 1 : 0;

  const s1Matches = new Array(s1.length).fill(false);
  const s2Matches = new Array(s2.length).fill(false);
  let matches = 0;
  let transpositions = 0;

  for (let i = 0; i < s1.length; i++) {
    const start = Math.max(0, i - maxDist);
    const end = Math.min(i + maxDist + 1, s2.length);
    for (let j = start; j < end; j++) {
      if (s2Matches[j] || s1[i] !== s2[j]) continue;
      s1Matches[i] = true;
      s2Matches[j] = true;
      matches++;
      break;
    }
  }
  if (matches === 0) return 0;

  let k = 0;
  for (let i = 0; i < s1.length; i++) {
    if (!s1Matches[i]) continue;
    while (!s2Matches[k]) k++;
    if (s1[i] !== s2[k]) transpositions++;
    k++;
  }
  return (matches / s1.length + matches / s2.length + (matches - transpositions / 2) / matches) / 3;
}

/**
 * Split an artist credit into normalised comparison parts (multi-artist
 * separators, then letters/digits only; parts shorter than 2 chars dropped).
 */
export function artistParts(artist) {
  return artist
    .split(ARTIST_PART_SEPARATOR_RE)
    .map((part) => part.toLowerCase().replace(LETTER_OR_DIGIT_RE, ""))
    .filter((part) => part.length >= 2);
}

/** True when [needle] appears as a contiguous run of tokens in [haystack]. */
export function containsRun(haystack, needle) {
  if (needle.length === 0 || needle.length > haystack.length) return false;
  for (let start = 0; start <= haystack.length - needle.length; start++) {
    let hit = true;
    for (let i = 0; i < needle.length; i++) {
      if (haystack[start + i] !== needle[i]) {
        hit = false;
        break;
      }
    }
    if (hit) return true;
  }
  return false;
}
