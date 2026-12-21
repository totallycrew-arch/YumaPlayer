/*
 * YumaPlayer (2026) | GPL-3.0 License | Contributors: see git history
 *
 * Pure host-side room logic: the wire room state built from a player queue
 * snapshot, guest control/add gating, control-action mapping against the
 * live queue, lastActorId attribution and the participants snapshot — the JS
 * counterpart of ServiceTogetherCoordinator + TogetherOnlineHost (ADR-017:
 * the Kotlin module stays the specification). No Spotify or network access
 * here; host.js wires this to the player and the relay. Covered by
 * test/hoststate.test.js.
 */

/** How often the host samples the local player looking for intent changes (TogetherPlaybackSync.HostPollIntervalMs). */
export const HOST_POLL_INTERVAL_MS = 200;
/** Progress-only heartbeat cadence while the host intent is unchanged (TogetherPlaybackSync.IdleBroadcastIntervalMs). */
export const IDLE_BROADCAST_INTERVAL_MS = 2000;
/** Retained alias for callers that still refer to the broadcast cadence. */
export const BROADCAST_INTERVAL_MS = IDLE_BROADCAST_INTERVAL_MS;
/** Bounded queue window carried in every room state (TogetherPlaybackSync.QueueWindowBehind/Ahead). */
export const QUEUE_WINDOW_BEHIND = 15;
export const QUEUE_WINDOW_AHEAD = 15;
/** A guest's request keeps lastActorId attribution for this long (Android: 2000ms). */
export const ACTOR_WINDOW_MS = 2000;

const TRACK_URI_PREFIX = "spotify:track:";
/** Spotify base62 ids are 22 chars; YouTube ids (Android rooms) are 11. */
const SPOTIFY_ID_PATTERN = /^[A-Za-z0-9]{22}$/;

/**
 * Spotify repeat numbers (0 off / 1 all / 2 one) and Android media3 repeat
 * modes (0 off / 1 one / 2 all) disagree about 1 and 2 — the wire always
 * carries media3 semantics (TogetherRoomState.repeatMode), so swap both ways.
 */
function swapRepeatMode(mode) {
  if (mode === 1) return 2;
  if (mode === 2) return 1;
  return 0;
}

/** Local Spotify repeat number → media3 repeat mode for the wire. */
export function roomRepeatFromSpotify(repeat) {
  return swapRepeatMode(repeat);
}

/** Wire media3 repeat mode → local Spotify repeat number. */
export function spotifyRepeatFromRoom(repeat) {
  return swapRepeatMode(repeat);
}

/** True when the room settings allow guests to drive playback. */
export function guestControlEnabled(settings) {
  return settings?.allowGuestsToControlPlayback === true;
}

/** True when the room settings allow guests to queue tracks. */
export function guestAddEnabled(settings) {
  return settings?.allowGuestsToAddTracks === true;
}

/**
 * Canonical track identity for wire-id comparisons: the Spicetify host sends
 * bare base62 ids, an Android host sends `spotify:<id>`, and guests echo
 * `spotify:<id>`/`spotify:track:<id>`/bare ids — both sides match through
 * this helper. YouTube ids (11 chars) pass through untouched.
 */
export function canonicalTrackId(trackId) {
  if (typeof trackId !== "string") return "";
  let id = trackId.trim();
  if (id.startsWith(TRACK_URI_PREFIX)) id = id.slice(TRACK_URI_PREFIX.length);
  else if (id.startsWith("spotify:")) id = id.slice("spotify:".length);
  return id;
}

/**
 * Direct uri for a guest-added track: PC guests send bare Spotify ids,
 * Android guests send `spotify:<id>`; a YouTube id returns null so host.js
 * falls back to resolveTrack.
 */
export function directSpotifyUri(trackId) {
  const id = canonicalTrackId(trackId);
  if (!SPOTIFY_ID_PATTERN.test(id)) return null;
  return `${TRACK_URI_PREFIX}${id}`;
}

/** Normalise a wire position: non-numbers become 0, always integer ms. */
function normalizePosition(positionMs) {
  return Number.isFinite(positionMs) ? Math.max(0, Math.round(positionMs)) : 0;
}

function isTrackItem(item) {
  return typeof item?.uri === "string" && item.uri.startsWith(TRACK_URI_PREFIX);
}

function trackIdOf(item) {
  return item.uri.slice(TRACK_URI_PREFIX.length);
}

/**
 * The host's live queue in room order: played history, the current track and
 * everything up next — Android's mediaItems equivalent, so an advancing host
 * moves currentIndex instead of forcing guests to rebuild their queues.
 * Non-track items (podcasts) never reach the wire and never shift indices.
 * @returns {{list: object[], currentIndex: number}} empty when nothing plays
 */
function roomQueueOf(snapshot) {
  const list = [];
  // Spotify exposes played history most-recent-first: xpui reads
  // previousItems.at(0) as the track a back() would return to. The wire
  // queue mirrors Android's mediaItems — oldest history first, then the
  // current track, then upcoming — so a host skip advances currentIndex
  // instead of reshuffling the whole window. Reverse before filtering so
  // non-track entries never shift the chronological order.
  for (const item of [...(snapshot?.prev ?? [])].reverse()) {
    if (isTrackItem(item)) list.push(item);
  }
  if (!isTrackItem(snapshot?.current)) return { list: [], currentIndex: 0 };
  const currentIndex = list.length;
  list.push(snapshot.current);
  for (const item of snapshot?.next ?? []) if (isTrackItem(item)) list.push(item);
  return { list, currentIndex };
}

/**
 * One TogetherTrack for a queue item. thumbnailUrl converts Spotify's
 * internal scheme to the https URL Android clients can load; a missing
 * thumbnail omits the key (kotlinx omits nulls).
 */
function trackFromItem(item) {
  const meta = item.metadata ?? {};
  const durationMs = Number(meta.duration);
  const artist = typeof meta.artist_name === "string" ? meta.artist_name.trim() : "";
  const image = typeof meta.image_url === "string" ? meta.image_url : "";
  const track = {
    id: trackIdOf(item),
    title: typeof meta.title === "string" ? meta.title : "",
    artists: artist ? [artist] : [],
    durationSec: Number.isFinite(durationMs) && durationMs > 0 ? Math.round(durationMs / 1000) : -1,
  };
  if (image.startsWith("spotify:image:")) {
    track.thumbnailUrl = `https://i.scdn.co/image/${image.slice("spotify:image:".length)}`;
  } else if (image.startsWith("https://")) {
    track.thumbnailUrl = image;
  }
  // Protocol v2: stable queue-entry identity independent of window position.
  track.instanceId = typeof item.uid === "string" ? item.uid : "";
  return track;
}

/**
 * Build the bounded wire queue window + relative currentIndex from a live
 * snapshot (player.js queueSnapshot). Only up to QUEUE_WINDOW_BEHIND entries
 * before and QUEUE_WINDOW_AHEAD after the current track travel on the wire;
 * windowStartIndex carries the absolute position so guests can merge slides.
 * queueHash stays blank: Android's needsQueueRebuild falls back to id-list
 * comparison when the hash is blank, so no md5 port needed.
 * @returns {{queue: object[], currentIndex: number, windowStartIndex: number}}
 */
export function buildQueue(snapshot, maxBehind = QUEUE_WINDOW_BEHIND, maxAhead = QUEUE_WINDOW_AHEAD) {
  const { list, currentIndex } = roomQueueOf(snapshot);
  if (list.length === 0) return { queue: [], currentIndex: 0, windowStartIndex: 0 };
  const start = Math.max(0, currentIndex - Math.max(0, maxBehind));
  const end = Math.min(list.length, currentIndex + Math.max(0, maxAhead) + 1);
  return {
    queue: list.slice(start, end).map(trackFromItem),
    currentIndex: currentIndex - start,
    windowStartIndex: start,
  };
}

/** Identity key of one queue entry (prefers instanceId/uid, falls back to track id). */
function entryIdentityKey(item) {
  const uid = typeof item?.uid === "string" ? item.uid.trim() : "";
  return uid || canonicalTrackId(trackIdOf(item));
}

/** Signature of the full host queue structure: detects inserts/removals/reorders. */
export function queueSignature(snapshot) {
  const { list } = roomQueueOf(snapshot);
  return list.map(entryIdentityKey).join("|");
}

/**
 * Host-side playback intent sample. [anchorKey] changes when the current entry
 * changes; only a real discontinuity bumps the revision (TogetherHostRevisionTracker).
 */
export function playbackSample({ snapshot, spotifyRepeat, shuffleEnabled, isPlaying, positionMs }) {
  const { list, currentIndex } = roomQueueOf(snapshot);
  const current = list[currentIndex];
  return {
    anchorKey: current ? entryIdentityKey(current) : "",
    isPlaying: isPlaying === true,
    repeatMode: roomRepeatFromSpotify(spotifyRepeat),
    shuffleEnabled: shuffleEnabled === true,
    queueSignature: list.map(entryIdentityKey).join("|"),
    positionMs: normalizePosition(positionMs),
  };
}

/**
 * JS counterpart of TogetherHostRevisionTracker: bumps only on intent changes
 * (track/queue/play-state/repeat/shuffle or a seek beyond the jump threshold),
 * never on ordinary progress heartbeats.
 */
export class HostRevisionTracker {
  constructor(positionJumpThresholdMs = 1500) {
    this.positionJumpThresholdMs = positionJumpThresholdMs;
    this.lastSample = null;
    this.lastSampleAtMs = 0;
    this.currentRevision = 0;
  }

  observe(sample, nowMs) {
    const previous = this.lastSample;
    let discontinuity = false;
    if (!previous) {
      discontinuity = true;
    } else {
      const extrapolated =
        previous.isPlaying && sample.isPlaying
          ? previous.positionMs + Math.max(0, nowMs - this.lastSampleAtMs)
          : previous.positionMs;
      discontinuity =
        previous.anchorKey !== sample.anchorKey ||
        previous.isPlaying !== sample.isPlaying ||
        previous.repeatMode !== sample.repeatMode ||
        previous.shuffleEnabled !== sample.shuffleEnabled ||
        previous.queueSignature !== sample.queueSignature ||
        Math.abs(sample.positionMs - extrapolated) > this.positionJumpThresholdMs;
    }
    if (discontinuity) this.currentRevision += 1;
    this.lastSample = sample;
    this.lastSampleAtMs = nowMs;
    return this.currentRevision;
  }

  reset() {
    this.lastSample = null;
    this.lastSampleAtMs = 0;
    this.currentRevision = 0;
  }
}

/** Record which guest triggered the latest change (Android noteRemoteAction). */
export function noteActor(participantId, nowMs) {
  return { participantId, atMs: nowMs };
}

/**
 * lastActorId for the next broadcast: the noted guest while their action is
 * inside the 2s attribution window, otherwise the host (blank → host).
 * @param {{participantId: string, atMs: number}|null} actor
 */
export function resolveActor(actor, hostId, nowMs) {
  if (actor?.participantId && nowMs - actor.atMs <= ACTOR_WINDOW_MS) return actor.participantId;
  return hostId;
}

/**
 * Participants for the wire: host first, then guests sorted by lowercase
 * name (TogetherOnlineHost.rebuildParticipantsSnapshot).
 * @param {Map<string, {id: string, name: string, isPending?: boolean}>} guests
 */
export function buildParticipants(hostId, hostName, guests) {
  const host = { id: hostId, name: hostName, isHost: true, isPending: false, isConnected: true };
  const list = [...(guests?.values() ?? [])]
    .slice()
    .sort((a, b) => a.name.toLowerCase().localeCompare(b.name.toLowerCase()))
    .map((guest) => ({
      id: guest.id,
      name: guest.name,
      isHost: false,
      isPending: guest.isPending === true,
      isConnected: true,
    }));
  return [host, ...list];
}

/**
 * Compose one TogetherRoomState for the broadcast loop.
 * @param {object} args
 * @param {string} args.sessionId
 * @param {string} args.hostId our participant id (server_welcome)
 * @param {object[]} args.participants from buildParticipants
 * @param {object} args.settings TogetherRoomSettings (live room settings)
 * @param {object} args.snapshot player queue snapshot
 * @param {number} args.spotifyRepeat local repeat number (Spotify semantics)
 * @param {boolean} args.shuffleEnabled
 * @param {boolean} args.isPlaying
 * @param {number} args.positionMs
 * @param {number} args.sentAtMs Date.now() — staleness compares are host-vs-host
 * @param {{participantId: string, atMs: number}|null} args.actor
 * @param {number} [args.revision] host intent revision (protocol v2)
 * @param {number} [args.sentAtServerMs] relay-server estimate when sampled (protocol v2)
 */
export function buildRoomState(args) {
  const { queue, currentIndex, windowStartIndex } = buildQueue(args.snapshot);
  return {
    sessionId: args.sessionId,
    hostId: args.hostId,
    participants: args.participants,
    settings: args.settings,
    queue,
    queueHash: "",
    currentIndex,
    isPlaying: args.isPlaying === true,
    positionMs: normalizePosition(args.positionMs),
    repeatMode: roomRepeatFromSpotify(args.spotifyRepeat),
    shuffleEnabled: args.shuffleEnabled === true,
    sentAtElapsedRealtimeMs: args.sentAtMs,
    lastActorId: resolveActor(args.actor, args.hostId, args.sentAtMs),
    revision: Number.isFinite(args.revision) ? Math.max(0, Math.trunc(args.revision)) : 0,
    sentAtServerMs: Number.isFinite(args.sentAtServerMs) ? Math.max(0, Math.trunc(args.sentAtServerMs)) : 0,
    windowStartIndex,
  };
}

/**
 * Map a guest ControlAction onto the host's live queue. Returns an op for
 * host.js or null for a no-op — mirroring applyHostControl (unknown ids and
 * out-of-range indices are silently dropped, Android parity).
 * @param {object} action wire ControlAction
 * @param {{prev: object[], current: object|null, next: object[]}} snapshot
 * @param {boolean} isPlaying local playback state (skip auto-plays on Spotify)
 * @returns {{op: string, [key: string]: any}|null}
 */
export function mapControlAction(action, snapshot, isPlaying) {
  switch (action?.type) {
    case "play":
      return { op: "play" };
    case "pause":
      return { op: "pause" };
    case "seek_to":
      return { op: "seek", positionMs: normalizePosition(action.positionMs) };
    case "skip_next":
      // Android gates on hasNextMediaItem; an empty tail must not restart.
      return snapshot?.next?.length > 0 ? { op: "next" } : null;
    case "skip_previous":
      // Spotify's own back() handles restart-current vs previous-item.
      return { op: "back" };
    case "set_repeat_mode":
      return { op: "setRepeat", repeat: spotifyRepeatFromRoom(action.repeatMode) };
    case "set_shuffle_enabled":
      return { op: "setShuffle", shuffle: action.shuffleEnabled === true };
    case "seek_to_index":
      return mapJumpAt(snapshot, indexOfAction(action), action.positionMs, isPlaying);
    case "seek_to_track":
      return mapJumpAt(snapshot, indexOfTrack(snapshot, action.trackId), action.positionMs, isPlaying);
    default:
      return null;
  }
}

function indexOfAction(action) {
  const index = Number.isFinite(action.index) ? Math.floor(action.index) : -1;
  return Math.max(0, index); // Android coerceAtLeast(0)
}

function indexOfTrack(snapshot, trackId) {
  const id = canonicalTrackId(trackId);
  if (!id) return -1;
  return roomQueueOf(snapshot).list.findIndex((item) => canonicalTrackId(trackIdOf(item)) === id);
}

function mapJumpAt(snapshot, index, positionMs, isPlaying) {
  const { list, currentIndex } = roomQueueOf(snapshot);
  const item = list[index];
  if (!item) return null; // Android: index outside mediaItems → no-op
  const position = normalizePosition(positionMs);
  if (index === currentIndex) return { op: "seek", positionMs: position };
  return {
    op: "jump",
    uri: item.uri,
    uid: item.uid,
    positionMs: position,
    // Spotify's skipTo auto-plays; a paused room must stay paused after.
    shouldPlay: isPlaying === true,
  };
}
