import test from "node:test";
import assert from "node:assert/strict";
import {
  ACTOR_WINDOW_MS,
  HOST_POLL_INTERVAL_MS,
  HostRevisionTracker,
  IDLE_BROADCAST_INTERVAL_MS,
  QUEUE_WINDOW_AHEAD,
  QUEUE_WINDOW_BEHIND,
  buildParticipants,
  buildQueue,
  buildRoomState,
  canonicalTrackId,
  directSpotifyUri,
  guestAddEnabled,
  guestControlEnabled,
  mapControlAction,
  noteActor,
  playbackSample,
  queueSignature,
  resolveActor,
  roomRepeatFromSpotify,
  spotifyRepeatFromRoom,
} from "../src/hoststate.js";

const TRACK_A = "aaaaaaaaaaaaaaaaaaaaaa";
const TRACK_B = "bbbbbbbbbbbbbbbbbbbbbb";
const TRACK_C = "cccccccccccccccccccccc";
const TRACK_D = "dddddddddddddddddddddd";

function item(id, metadataOverride) {
  return {
    uri: `spotify:track:${id}`,
    uid: `uid-${id}`,
    metadata: {
      title: "Loverboy",
      artist_name: "A-Wall",
      duration: "224520",
      image_url: "spotify:image:ab67616d00001e022c025e1e5585b4bdcd0b303f",
      ...metadataOverride,
    },
  };
}

function snapshot() {
  return {
    prev: [item(TRACK_A)],
    current: item(TRACK_B),
    next: [item(TRACK_C), item(TRACK_D)],
  };
}

test("spec constants match the Kotlin module", () => {
  assert.equal(HOST_POLL_INTERVAL_MS, 200); // TogetherPlaybackSync.HostPollIntervalMs
  assert.equal(IDLE_BROADCAST_INTERVAL_MS, 2000); // TogetherPlaybackSync.IdleBroadcastIntervalMs
  assert.equal(QUEUE_WINDOW_BEHIND, 15);
  assert.equal(QUEUE_WINDOW_AHEAD, 15);
  assert.equal(ACTOR_WINDOW_MS, 2000); // ServiceTogetherCoordinator.RemoteActionActorWindowMs
});

test("queue spans history, current and upcoming with currentIndex after history", () => {
  const { queue, currentIndex, windowStartIndex } = buildQueue(snapshot());
  assert.deepEqual(
    queue.map((track) => track.id),
    [TRACK_A, TRACK_B, TRACK_C, TRACK_D],
  );
  assert.equal(currentIndex, 1);
  assert.equal(windowStartIndex, 0);
});

test("history is oldest-first so a host skip advances the current index", () => {
  // Spicetify reports prevTracks most-recent-first (prev[0] is the back()
  // target). The wire queue must be chronological or an Android guest sees
  // its history reshuffle on every skip.
  const snap = {
    prev: [item(TRACK_B), item(TRACK_A)],
    current: item(TRACK_C),
    next: [item(TRACK_D)],
  };
  const { queue, currentIndex, windowStartIndex } = buildQueue(snap);
  assert.deepEqual(queue.map((t) => t.id), [TRACK_A, TRACK_B, TRACK_C, TRACK_D]);
  assert.equal(currentIndex, 2);
  assert.equal(windowStartIndex, 0);

  // After the host skips again, the previous current becomes the newest
  // history entry — the guest's index moves forward by one, not backwards.
  const skipped = { prev: [item(TRACK_C), item(TRACK_B), item(TRACK_A)], current: item(TRACK_D), next: [] };
  const after = buildQueue(skipped);
  assert.deepEqual(after.queue.map((t) => t.id), [TRACK_A, TRACK_B, TRACK_C, TRACK_D]);
  assert.equal(after.currentIndex, 3);
  assert.equal(queueSignature(skipped).split("|")[after.currentIndex], `uid-${TRACK_D}`);
});

test("queue is bounded to 15 behind and 15 ahead with absolute windowStartIndex", () => {
  const prev = Array.from({ length: 25 }, (_, i) => item(String(i).padStart(22, "a").slice(0, 22)));
  const next = Array.from({ length: 25 }, (_, i) => item(String(100 + i).padStart(22, "b").slice(0, 22)));
  const current = item(TRACK_B);
  const { queue, currentIndex, windowStartIndex } = buildQueue({ prev, current, next });
  assert.equal(queue.length, QUEUE_WINDOW_BEHIND + 1 + QUEUE_WINDOW_AHEAD);
  assert.equal(windowStartIndex, 25 - QUEUE_WINDOW_BEHIND);
  assert.equal(currentIndex, QUEUE_WINDOW_BEHIND);
  assert.equal(queue[currentIndex].id, TRACK_B);
  // prev is most-recent-first, so the retained window is the newest 15
  // history entries in chronological order: prev[14] … prev[0].
  assert.equal(queue[0].id, prev[QUEUE_WINDOW_BEHIND - 1].uri.slice("spotify:track:".length));
});

test("track fields mirror TogetherTrack: seconds, single artist, https thumbnail, instanceId", () => {
  const { queue } = buildQueue(snapshot());
  assert.deepEqual(queue[0], {
    id: TRACK_A,
    title: "Loverboy",
    artists: ["A-Wall"],
    durationSec: 225,
    thumbnailUrl: "https://i.scdn.co/image/ab67616d00001e022c025e1e5585b4bdcd0b303f",
    instanceId: `uid-${TRACK_A}`,
  });
});

test("missing metadata degrades to the Kotlin defaults", () => {
  const bare = { uri: `spotify:track:${TRACK_C}`, uid: "u", metadata: {} };
  const { queue } = buildQueue({ prev: [], current: bare, next: [] });
  assert.deepEqual(queue[0], { id: TRACK_C, title: "", artists: [], durationSec: -1, instanceId: "u" });
});

test("queueSignature tracks entry identity order", () => {
  const first = queueSignature(snapshot());
  assert.equal(first, `uid-${TRACK_A}|uid-${TRACK_B}|uid-${TRACK_C}|uid-${TRACK_D}`);
  const changed = queueSignature({ ...snapshot(), next: [item(TRACK_C)] });
  assert.notEqual(changed, first);
});

test("HostRevisionTracker bumps only on intent changes, not progress heartbeats", () => {
  const tracker = new HostRevisionTracker();
  const base = {
    snapshot: snapshot(),
    spotifyRepeat: 0,
    shuffleEnabled: false,
    isPlaying: true,
    positionMs: 1000,
  };
  assert.equal(tracker.observe(playbackSample(base), 0), 1);
  assert.equal(tracker.observe(playbackSample({ ...base, positionMs: 3000 }), 2000), 1);
  assert.equal(tracker.observe(playbackSample({ ...base, positionMs: 5060 }), 4000), 1, "jitter ignored");
  assert.equal(tracker.observe(playbackSample({ ...base, isPlaying: false, positionMs: 5060 }), 4100), 2);
  assert.equal(tracker.observe(playbackSample({ ...base, isPlaying: false, positionMs: 5060 }), 6000), 2);
  assert.equal(tracker.observe(playbackSample({ ...base, isPlaying: true, positionMs: 5060, shuffleEnabled: true }), 6100), 3);
  assert.equal(tracker.observe(playbackSample({ ...base, isPlaying: true, positionMs: 12000, shuffleEnabled: true }), 6300), 4, "seek");
});

test("non-track entries never reach the wire or shift indices", () => {
  const snap = {
    prev: [{ uri: "spotify:episode:pod1", uid: "p", metadata: {} }, item(TRACK_A)],
    current: item(TRACK_B),
    next: [{ uri: "spotify:episode:pod2", uid: "p2", metadata: {} }, item(TRACK_C)],
  };
  const { queue, currentIndex } = buildQueue(snap);
  assert.deepEqual(
    queue.map((track) => track.id),
    [TRACK_A, TRACK_B, TRACK_C],
  );
  assert.equal(currentIndex, 1);
});

test("no playable current track yields an empty room queue", () => {
  assert.deepEqual(buildQueue({ prev: [item(TRACK_A)], current: null, next: [item(TRACK_C)] }), {
    queue: [],
    currentIndex: 0,
    windowStartIndex: 0,
  });
  const episode = { uri: "spotify:episode:pod1", uid: "p", metadata: {} };
  assert.deepEqual(buildQueue({ prev: [], current: episode, next: [] }), {
    queue: [],
    currentIndex: 0,
    windowStartIndex: 0,
  });
});

test("repeat modes swap between Spotify and media3 semantics both ways", () => {
  assert.equal(roomRepeatFromSpotify(0), 0);
  assert.equal(roomRepeatFromSpotify(1), 2); // Spotify "all" → media3 ALL
  assert.equal(roomRepeatFromSpotify(2), 1); // Spotify "one" → media3 ONE
  assert.equal(spotifyRepeatFromRoom(1), 2); // media3 ONE → Spotify "one"
  assert.equal(spotifyRepeatFromRoom(2), 1); // media3 ALL → Spotify "all"
  assert.equal(roomRepeatFromSpotify(9), 0);
  assert.equal(spotifyRepeatFromRoom(undefined), 0);
});

test("room-setting gates deny by default and only allow explicit true", () => {
  assert.equal(guestControlEnabled(undefined), false);
  assert.equal(guestControlEnabled({}), false);
  assert.equal(guestControlEnabled({ allowGuestsToControlPlayback: false }), false);
  assert.equal(guestControlEnabled({ allowGuestsToControlPlayback: true }), true);
  assert.equal(guestAddEnabled(undefined), false);
  assert.equal(guestAddEnabled({ allowGuestsToAddTracks: true }), true);
});

test("directSpotifyUri accepts base62 ids and rejects everything else", () => {
  assert.equal(directSpotifyUri(TRACK_A), `spotify:track:${TRACK_A}`);
  assert.equal(directSpotifyUri(` ${TRACK_A} `), `spotify:track:${TRACK_A}`);
  assert.equal(directSpotifyUri("dQw4w9WgXcQ"), null); // YouTube id (Android rooms)
  assert.equal(directSpotifyUri("short"), null);
  assert.equal(directSpotifyUri(""), null);
  assert.equal(directSpotifyUri(undefined), null);
  assert.equal(directSpotifyUri(`${TRACK_A}!`), null);
});

test("directSpotifyUri maps Android placeholder ids onto the track uri", () => {
  assert.equal(directSpotifyUri(`spotify:${TRACK_A}`), `spotify:track:${TRACK_A}`);
  assert.equal(directSpotifyUri(`spotify:track:${TRACK_A}`), `spotify:track:${TRACK_A}`);
  assert.equal(directSpotifyUri(` spotify:${TRACK_A} `), `spotify:track:${TRACK_A}`);
});

test("canonicalTrackId compares every wire id form by track identity", () => {
  assert.equal(canonicalTrackId(TRACK_A), TRACK_A);
  assert.equal(canonicalTrackId(` spotify:${TRACK_A} `), TRACK_A);
  assert.equal(canonicalTrackId(`spotify:track:${TRACK_A}`), TRACK_A);
  assert.equal(canonicalTrackId("dQw4w9WgXcQ"), "dQw4w9WgXcQ"); // YouTube id unchanged
  assert.equal(canonicalTrackId(""), "");
  assert.equal(canonicalTrackId(undefined), "");
  assert.equal(canonicalTrackId(42), "");
});

test("actor attribution holds for the window then falls back to the host", () => {
  const actor = noteActor("p-guest", 10_000);
  assert.equal(resolveActor(actor, "p-host", 10_000), "p-guest");
  assert.equal(resolveActor(actor, "p-host", 10_000 + ACTOR_WINDOW_MS), "p-guest");
  assert.equal(resolveActor(actor, "p-host", 10_000 + ACTOR_WINDOW_MS + 1), "p-host");
  assert.equal(resolveActor(null, "p-host", 20_000), "p-host");
  assert.equal(resolveActor({ participantId: "", atMs: 20_000 }, "p-host", 20_000), "p-host");
});

test("participants list leads with the host and sorts guests by lowercase name", () => {
  const guests = new Map([
    ["p2", { id: "p2", name: "zeta", isPending: false }],
    ["p1", { id: "p1", name: "Alpha", isPending: true }],
  ]);
  const list = buildParticipants("p-host", "Host", guests);
  assert.deepEqual(list, [
    { id: "p-host", name: "Host", isHost: true, isPending: false, isConnected: true },
    { id: "p1", name: "Alpha", isHost: false, isPending: true, isConnected: true },
    { id: "p2", name: "zeta", isHost: false, isPending: false, isConnected: true },
  ]);
  assert.deepEqual(buildParticipants("p-host", "Host", new Map()), [
    { id: "p-host", name: "Host", isHost: true, isPending: false, isConnected: true },
  ]);
});

test("room state carries exactly the TogetherRoomState field set", () => {
  const state = buildRoomState({
    sessionId: "sess-01HXYZ",
    hostId: "p-host",
    participants: buildParticipants("p-host", "Host", new Map()),
    settings: { allowGuestsToAddTracks: true, allowGuestsToControlPlayback: false, requireHostApprovalToJoin: false },
    snapshot: snapshot(),
    spotifyRepeat: 1,
    shuffleEnabled: true,
    isPlaying: true,
    positionMs: 65432.4,
    sentAtMs: 1_234_567_890,
    actor: noteActor("p-guest", 1_234_567_800),
    revision: 5,
    sentAtServerMs: 1_700_000_000_123,
  });
  assert.deepEqual(Object.keys(state).sort(), [
    "currentIndex",
    "hostId",
    "isPlaying",
    "lastActorId",
    "participants",
    "positionMs",
    "queue",
    "queueHash",
    "repeatMode",
    "revision",
    "sentAtElapsedRealtimeMs",
    "sentAtServerMs",
    "sessionId",
    "settings",
    "shuffleEnabled",
    "windowStartIndex",
  ]);
  assert.equal(state.queueHash, ""); // blank is legal → Android falls back to id compare
  assert.equal(state.repeatMode, 2); // Spotify 1 (all) → media3 ALL
  assert.equal(state.positionMs, 65432);
  assert.equal(state.lastActorId, "p-guest"); // actor inside the 2s window
  assert.equal(state.revision, 5);
  assert.equal(state.sentAtServerMs, 1_700_000_000_123);
  assert.equal(state.windowStartIndex, 0);
});

test("room state normalises position, flags and expired actors", () => {
  const base = {
    sessionId: "s",
    hostId: "p-host",
    participants: [],
    settings: {},
    snapshot: { prev: [], current: item(TRACK_B), next: [] },
    spotifyRepeat: 0,
    shuffleEnabled: false,
    isPlaying: "yes",
    positionMs: -5,
    sentAtMs: 10_000,
    actor: noteActor("p-guest", 1_000),
  };
  const state = buildRoomState(base);
  assert.equal(state.positionMs, 0);
  assert.equal(state.isPlaying, false);
  assert.equal(state.shuffleEnabled, false);
  assert.equal(state.lastActorId, "p-host"); // actor older than the window
  assert.equal(state.currentIndex, 0);
  assert.equal(state.queue.length, 1);
});

test("control mapping covers play, pause, seek and skip actions", () => {
  const snap = snapshot();
  assert.deepEqual(mapControlAction({ type: "play" }, snap, false), { op: "play" });
  assert.deepEqual(mapControlAction({ type: "pause" }, snap, true), { op: "pause" });
  assert.deepEqual(mapControlAction({ type: "seek_to", positionMs: 65432.7 }, snap, true), {
    op: "seek",
    positionMs: 65433,
  });
  assert.deepEqual(mapControlAction({ type: "seek_to", positionMs: -100 }, snap, true), {
    op: "seek",
    positionMs: 0,
  });
  assert.deepEqual(mapControlAction({ type: "skip_next" }, snap, true), { op: "next" });
  assert.deepEqual(mapControlAction({ type: "skip_previous" }, snap, true), { op: "back" });
  // Android hasNextMediaItem gate: an empty tail must not restart the track.
  assert.equal(mapControlAction({ type: "skip_next" }, { prev: [], current: item(TRACK_B), next: [] }, true), null);
});

test("control mapping converts repeat and shuffle to local semantics", () => {
  const snap = snapshot();
  assert.deepEqual(mapControlAction({ type: "set_repeat_mode", repeatMode: 1 }, snap, true), {
    op: "setRepeat",
    repeat: 2,
  });
  assert.deepEqual(mapControlAction({ type: "set_repeat_mode", repeatMode: 2 }, snap, true), {
    op: "setRepeat",
    repeat: 1,
  });
  assert.deepEqual(mapControlAction({ type: "set_shuffle_enabled", shuffleEnabled: true }, snap, false), {
    op: "setShuffle",
    shuffle: true,
  });
  assert.deepEqual(mapControlAction({ type: "set_shuffle_enabled", shuffleEnabled: false }, snap, true), {
    op: "setShuffle",
    shuffle: false,
  });
});

test("seek_to_track jumps to a queued track and seeks when it is the current one", () => {
  const snap = snapshot();
  const jump = mapControlAction({ type: "seek_to_track", trackId: TRACK_D, positionMs: 0 }, snap, true);
  assert.deepEqual(jump, {
    op: "jump",
    uri: `spotify:track:${TRACK_D}`,
    uid: `uid-${TRACK_D}`,
    positionMs: 0,
    shouldPlay: true,
  });
  const paused = mapControlAction({ type: "seek_to_track", trackId: TRACK_C, positionMs: 500 }, snap, false);
  assert.equal(paused.shouldPlay, false); // paused room stays paused after the jump
  assert.deepEqual(mapControlAction({ type: "seek_to_track", trackId: TRACK_B, positionMs: 900 }, snap, true), {
    op: "seek",
    positionMs: 900,
  });
  assert.equal(mapControlAction({ type: "seek_to_track", trackId: "unknown", positionMs: 0 }, snap, true), null);
  assert.equal(mapControlAction({ type: "seek_to_track", trackId: "  ", positionMs: 0 }, snap, true), null);
});

test("seek_to_track matches Android placeholder and uri id forms", () => {
  const snap = snapshot();
  // Android guests echo their local media id (`spotify:<id>`); Spicetify
  // guests echo the bare room id. Both must locate the same queue entry.
  assert.deepEqual(mapControlAction({ type: "seek_to_track", trackId: `spotify:${TRACK_D}`, positionMs: 0 }, snap, true), {
    op: "jump",
    uri: `spotify:track:${TRACK_D}`,
    uid: `uid-${TRACK_D}`,
    positionMs: 0,
    shouldPlay: true,
  });
  assert.deepEqual(mapControlAction({ type: "seek_to_track", trackId: `spotify:track:${TRACK_B}`, positionMs: 900 }, snap, true), {
    op: "seek",
    positionMs: 900,
  });
});

test("seek_to_index addresses the room queue with Android's coercion rules", () => {
  const snap = snapshot();
  // Index 2 → third room entry (TRACK_C), a jump with the live uid.
  assert.deepEqual(mapControlAction({ type: "seek_to_index", index: 2, positionMs: 0 }, snap, true), {
    op: "jump",
    uri: `spotify:track:${TRACK_C}`,
    uid: `uid-${TRACK_C}`,
    positionMs: 0,
    shouldPlay: true,
  });
  // Index 1 is the current track → plain seek.
  assert.deepEqual(mapControlAction({ type: "seek_to_index", index: 1, positionMs: 42 }, snap, true), {
    op: "seek",
    positionMs: 42,
  });
  // Negative coerces to 0 (Android coerceAtLeast(0)) → first history entry.
  assert.equal(mapControlAction({ type: "seek_to_index", index: -5 }, snap, true)?.op, "jump");
  // Out of range and malformed indices are silent no-ops.
  assert.equal(mapControlAction({ type: "seek_to_index", index: 99 }, snap, true), null);
  assert.equal(mapControlAction({ type: "seek_to_index", index: "x" }, snap, true)?.op, "jump"); // NaN → 0
  assert.equal(mapControlAction({ type: "seek_to_track", trackId: TRACK_C }, { prev: [], current: item(TRACK_B), next: [] }, true), null);
});

test("unknown control actions are dropped", () => {
  assert.equal(mapControlAction({ type: "teleport" }, snapshot(), true), null);
  assert.equal(mapControlAction(undefined, snapshot(), true), null);
  // Play/pause do not need a queue — they apply even with an empty snapshot.
  assert.deepEqual(mapControlAction({ type: "play" }, null, true), { op: "play" });
});
