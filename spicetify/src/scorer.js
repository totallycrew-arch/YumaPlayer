/*
 * YumaPlayer (2026) | GPL-3.0 License | Contributors: see git history
 *
 * Track scorer ported from spotifycore's SpotifySearchScorer (source of truth:
 * spotifycore/src/com/muwmx/yuma/spotify/matching/SpotifySearchScorer.kt).
 * Philosophy (unchanged): NEVER accept a wrong recording — live/cover/
 * sped-up/karaoke/alt-mix. Pure logic; covered by test/scorer.test.js.
 */
import {
  artistParts,
  canonicalArtist,
  canonicalTitle,
  containsRun,
  jaroWinklerSimilarity,
} from "./matcher.js";

const DUR_TOLERANCE_SEC = 5;
const TITLE_SIM_THRESHOLD = 0.92;
const ARTIST_SIM_THRESHOLD = 0.85;
const CREDITED_ARTIST_SIM = 0.92;
const AMBIGUOUS_TITLE_SIM = 0.02;
const AMBIGUOUS_DUR_SEC = 2;
const SAME_RECORDING_DUR_SEC = 2;

const SLOWED_REVERB_RE = /slowed\s*(?:\+|&|and)\s*reverb/gi;
const SPEED_HYPHEN_RE = /\b(super|ultra|mega)\s*[-–—]\s*slowed\b/gi;
const TITLE_PART_DELIM_RE = /\s*[-–—/|~～]\s*/;
const KARAOKE_MARKERS_RE =
  /no guide melody|guide melody|off[ -]vocal|backing track|originally performed|in the style of|カラオケ|オフボーカル|オフ・ボーカル|インスト|原曲歌手|ガイドメロディ/i;

const VERSION_TOKENS = [
  "live", "concert", "unplugged", "session", "acoustic", "instrumental",
  "karaoke", "remaster", "remastered", "sped up", "spedup", "slowed",
  "super slowed", "ultra slowed", "mega slowed", "slowed + reverb", "reverb",
  "nightcore", "cover", "remix", "rework", "edit", "radio edit",
  "extended", "demo", "mono", "re-recorded", "rerecorded",
  "taylor's version", "commentary", "mtv",
  "piano", "lofi", "lo-fi", "tribute", "orchestral", "violin", "tutorial",
  "clean", "clean version", "edited",
];

/** One search candidate decision: accepted candidate (or null) + reason. */
export function pickGeneric(track, candidates, { titleOf, artistsOf, durationMsOf, explicitOf = () => false }) {
  const passers = candidates.filter((cand) =>
    passesGeneric(track, titleOf(cand), artistsOf(cand), durationMsOf(cand)),
  );
  if (passers.length === 0) return { accepted: null, score: 0, reason: "no candidate passed gates" };

  const best = passers.reduce((bestSoFar, cand) => {
    if (bestSoFar === null) return cand;
    return compareCandidates(track, cand, bestSoFar, { titleOf, artistsOf, durationMsOf, explicitOf }) < 0
      ? cand
      : bestSoFar;
  }, null);

  const bestCredited = isCreditedTo(track.artist, artistsOf(best));
  const bestDur = durDeltaSec(track.durationMs, durationMsOf(best));
  const bestSim = effectiveTitleSim(track.title, titleOf(best));

  const ambiguous = passers.some((other) => {
    if (other === best) return false;
    if (isCreditedTo(track.artist, artistsOf(other)) !== bestCredited) return false;
    if (Math.abs(effectiveTitleSim(track.title, titleOf(other)) - bestSim) > AMBIGUOUS_TITLE_SIM) return false;
    if (Math.abs(durDeltaSec(track.durationMs, durationMsOf(other)) - bestDur) > AMBIGUOUS_DUR_SEC) return false;
    return !sameRecording(
      titleOf(best), artistsOf(best), durationMsOf(best),
      titleOf(other), artistsOf(other), durationMsOf(other),
    );
  });

  if (ambiguous && (bestSim < 0.95 || bestDur > 2)) return { accepted: null, score: bestSim, reason: "ambiguous" };
  return { accepted: best, score: bestSim, reason: "accepted" };
}

function compareCandidates(track, a, b, { titleOf, artistsOf, durationMsOf, explicitOf }) {
  const credited = isCreditedTo(track.artist, artistsOf(a)) === isCreditedTo(track.artist, artistsOf(b));
  if (!credited) return isCreditedTo(track.artist, artistsOf(a)) ? -1 : 1;
  const explicit = explicitOf(a) === explicitOf(b);
  if (!explicit) return explicitOf(a) ? -1 : 1;
  const dur = durDeltaSec(track.durationMs, durationMsOf(a)) - durDeltaSec(track.durationMs, durationMsOf(b));
  if (dur !== 0) return dur;
  return effectiveTitleSim(track.title, titleOf(b)) - effectiveTitleSim(track.title, titleOf(a));
}

/**
 * Single-candidate gate: duration within ±5s, title similarity ≥ 0.92,
 * artist evidence, no version conflict. Mirrors SpotifySearchScorer.passesGeneric.
 */
export function passesGeneric(track, candTitle, candArtists, candDurationMs) {
  const durKnown = track.durationMs != null && track.durationMs > 0 && candDurationMs > 0;
  if (!durKnown) return false;
  const durDelta = durDeltaSec(track.durationMs, candDurationMs);
  if (durDelta > DUR_TOLERANCE_SEC) return false;

  const titleSim = effectiveTitleSim(track.title, candTitle);
  if (titleSim < TITLE_SIM_THRESHOLD) return false;
  if (!artistOk(track.artist, candArtists, candTitle, titleSim, durDelta)) return false;
  if (versionConflict(track.title, candTitle)) return false;
  return true;
}

/** Direct JW on canonical titles, falling back to delimiter-part comparisons. */
export function effectiveTitleSim(trackTitle, candTitle) {
  const normTrack = canonicalTitle(trackTitle);
  const normCand = canonicalTitle(candTitle);
  const direct = jaroWinklerSimilarity(normTrack, normCand);
  if (direct >= TITLE_SIM_THRESHOLD) return direct;

  const candParts = candTitle.split(TITLE_PART_DELIM_RE).map(canonicalTitle).filter(Boolean);
  const trackParts = trackTitle.split(TITLE_PART_DELIM_RE).map(canonicalTitle).filter(Boolean);
  let maxSim = direct;
  for (const cp of candParts) maxSim = Math.max(maxSim, jaroWinklerSimilarity(normTrack, cp));
  for (const tp of trackParts) {
    maxSim = Math.max(maxSim, jaroWinklerSimilarity(tp, normCand));
    for (const cp of candParts) maxSim = Math.max(maxSim, jaroWinklerSimilarity(tp, cp));
  }
  return maxSim;
}

function artistOk(trackArtist, candArtists, candTitle, titleSim, durDelta) {
  const parts = artistParts(trackArtist);
  if (parts.length === 0) return false;

  const primary = parts[0];
  const primaryMatches = candArtists.some((candArtist) => artistPartMatches(primary, candArtist, titleSim, durDelta));
  if (primaryMatches) {
    const allCandText = [...candArtists, candTitle].join(" ");
    return parts.every(
      (part) =>
        candArtists.some((candArtist) => artistPartMatches(part, candArtist, titleSim, durDelta)) ||
        artistPartMatches(part, allCandText, titleSim, durDelta) ||
        (titleSim >= TITLE_SIM_THRESHOLD && durDelta <= 2),
    );
  }
  return parts.some((part) => candArtists.some((candArtist) => artistPartMatches(part, candArtist, titleSim, durDelta)));
}

function artistPartMatches(trackPart, candArtist, titleSim, durDelta) {
  const normTrack = canonicalArtist(trackPart);
  const normCand = canonicalArtist(candArtist);
  if (normTrack.length === 0 || normCand.length === 0) return false;
  if (jaroWinklerSimilarity(normTrack, normCand) >= ARTIST_SIM_THRESHOLD) return true;
  if (normCand.includes(normTrack) || normTrack.includes(normCand)) return true;

  const candTokens = candArtist.toLowerCase().split(/\W+/).filter(Boolean);
  const partTokens = trackPart.toLowerCase().split(/\W+/).filter(Boolean);
  if (containsRun(candTokens, partTokens)) return true;
  return titleSim >= TITLE_SIM_THRESHOLD && durDelta <= 2 && isCrossScript(trackPart, candArtist);
}

/** True when [trackArtist] is credited on the candidate (JW ≥ 0.92 on canonical parts). */
export function isCreditedTo(trackArtist, candidateArtists) {
  const wanted = artistParts(trackArtist).map(canonicalArtist).filter(Boolean);
  return candidateArtists.map(cleanArtist).some((credited) =>
    wanted.some((part) => credited === part || jaroWinklerSimilarity(credited, part) >= CREDITED_ARTIST_SIM),
  );
}

function sameRecording(titleA, artistsA, durA, titleB, artistsB, durB) {
  if (effectiveTitleSim(titleA, titleB) < TITLE_SIM_THRESHOLD) return false;
  if (durDeltaSec(durA, durB) > SAME_RECORDING_DUR_SEC) return false;
  const aArtists = new Set(artistsA.map(cleanArtist).filter(Boolean));
  const bArtists = new Set(artistsB.map(cleanArtist).filter(Boolean));
  if (aArtists.size === 0 || bArtists.size === 0) return true;
  for (const a of aArtists) {
    if (bArtists.has(a)) return true;
    for (const b of bArtists) if (isCrossScript(a, b)) return true;
  }
  return false;
}

function cleanArtist(artist) {
  return canonicalArtist(
    artist.replace(/\s*-\s*topic\b/gi, "").replace(/\s*official\b/gi, ""),
  );
}

/** Version conflict: one title carries a version token the other does not. */
export function versionConflict(trackTitle, candName) {
  const a = normalizeVariantText(trackTitle);
  const b = normalizeVariantText(candName);
  return (
    VERSION_TOKENS.some((token) => containsWord(a, token) !== containsWord(b, token)) ||
    KARAOKE_MARKERS_RE.test(a) !== KARAOKE_MARKERS_RE.test(b)
  );
}

function normalizeVariantText(text) {
  return text
    .toLowerCase()
    .replace(SLOWED_REVERB_RE, "slowed + reverb")
    .replace(SPEED_HYPHEN_RE, "$1 slowed");
}

function containsWord(haystack, token) {
  return new RegExp(`(?<![\\p{L}\\p{N}])${token.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?![\\p{L}\\p{N}])`, "u").test(
    haystack,
  );
}

export function isCrossScript(a, b) {
  return (isOnlyCjk(a) && isOnlyLatin(b)) || (isOnlyLatin(a) && isOnlyCjk(b));
}

function isOnlyCjk(s) {
  return hasCjk(s) && !hasLatin(s);
}

function isOnlyLatin(s) {
  return hasLatin(s) && !hasCjk(s);
}

function hasLatin(s) {
  return /[a-z]/i.test(s);
}

function hasCjk(s) {
  for (const ch of s) {
    const code = ch.codePointAt(0);
    if (
      (code >= 0x2e80 && code <= 0x9fff) ||
      (code >= 0x3040 && code <= 0x30ff) ||
      (code >= 0xf900 && code <= 0xfaff)
    ) {
      return true;
    }
  }
  return false;
}

function durDeltaSec(aMs, bMs) {
  return Math.floor(Math.abs(aMs - bMs) / 1000);
}

/**
 * Pick the best Spotify search candidate for a room track.
 * @param {{artist: string, title: string, durationMs: number}} track
 * @param {Array<{name: string, artists: Array<{name: string}>, duration_ms: number, explicit?: boolean}>} candidates
 * @returns {{accepted: object|null, score: number, reason: string}}
 */
export function pick(track, candidates) {
  return pickGeneric(track, candidates, {
    titleOf: (cand) => cand.name,
    artistsOf: (cand) => cand.artists.map((a) => a.name),
    durationMsOf: (cand) => cand.duration_ms,
    explicitOf: (cand) => cand.explicit === true,
  });
}
