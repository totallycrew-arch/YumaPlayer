import test from "node:test";
import assert from "node:assert/strict";
import {
  AUTO_ADVANCE_MARGIN_MS,
  DEDUPE_WINDOW_MS,
  ECHO_SUPPRESSION_MS,
  PENDING_TIMEOUT_MS,
  TRACK_CHANGE_NOTICE_MS,
  buildPlayPauseAction,
  buildSeekToTrackAction,
  dedupeAllows,
  evaluatePending,
  isAutoAdvance,
  isPlayPauseEcho,
  isTrackChangeEcho,
  trackIdForUri,
} from "../src/control.js";

const echo = (over = {}) => ({
  applying: false,
  suppressUntilMs: 0,
  lastRemoteIsPlaying: null,
  lastRemoteUri: null,
  ...over,
});

const room = (over = {}) => ({
  sessionId: "sess-01HXYZ",
  isPlaying: true,
  currentIndex: 0,
  queue: [{ id: "trk-1" }, { id: "trk-2" }],
  settings: { allowGuestsToControlPlayback: true },
  ...over,
});

// ---- action builders -------------------------------------------------------

test("play/pause actions are bare discriminators (Kotlin data objects)", () => {
  assert.deepEqual(buildPlayPauseAction(true), { type: "play" });
  assert.deepEqual(buildPlayPauseAction(false), { type: "pause" });
});

test("seek_to_track always writes a normalized positionMs (encodeDefaults = true)", () => {
  assert.deepEqual(buildSeekToTrackAction("trk-1", 0), { type: "seek_to_track", trackId: "trk-1", positionMs: 0 });
  assert.deepEqual(buildSeekToTrackAction("trk-1", 12.6), { type: "seek_to_track", trackId: "trk-1", positionMs: 13 });
  assert.equal(buildSeekToTrackAction("trk-1", -5).positionMs, 0);
});

// ---- echo suppression ------------------------------------------------------

test("an open remote apply suppresses every play/pause event", () => {
  assert.equal(isPlayPauseEcho(echo({ applying: true }), false, 5000), true);
  assert.equal(isPlayPauseEcho(echo({ applying: true }), true, 5000), true);
});

test("the post-apply window suppresses only values we just applied", () => {
  const state = echo({ suppressUntilMs: 1000, lastRemoteIsPlaying: false });
  assert.equal(isPlayPauseEcho(state, false, 500), true, "matching value inside the window");
  assert.equal(isPlayPauseEcho(state, true, 500), false, "disagreeing value is user intent");
  assert.equal(isPlayPauseEcho(state, false, 1000), false, "window expired");
  assert.equal(isPlayPauseEcho(echo({ suppressUntilMs: 1000 }), false, 500), false, "nothing applied yet");
});

test("track-change echo matches the applied uri inside the window", () => {
  const state = echo({ suppressUntilMs: 1000, lastRemoteUri: "spotify:track:A" });
  assert.equal(isTrackChangeEcho(state, "spotify:track:A", 999), true);
  assert.equal(isTrackChangeEcho(state, "spotify:track:B", 999), false);
  assert.equal(isTrackChangeEcho(state, "spotify:track:A", 1000), false);
  assert.equal(isTrackChangeEcho(echo({ applying: true }), "spotify:track:B", 0), true);
});

// ---- send dedupe -----------------------------------------------------------

test("identical actions inside the dedupe window collapse to one send", () => {
  const lastSent = { action: { type: "pause" }, atMs: 1000 };
  assert.equal(dedupeAllows({ type: "pause" }, lastSent, 1000 + DEDUPE_WINDOW_MS - 1), false);
  assert.equal(dedupeAllows({ type: "pause" }, lastSent, 1000 + DEDUPE_WINDOW_MS), true);
  assert.equal(dedupeAllows({ type: "play" }, lastSent, 1001), true, "different action passes");
  assert.equal(dedupeAllows({ type: "pause" }, null, 1001), true, "first send passes");
});

// ---- pending-control guard -------------------------------------------------

test("without a pending control every state proceeds", () => {
  assert.deepEqual(evaluatePending(null, room(), 5000), { action: "proceed", notice: null });
});

test("a state reflecting the sent control clears the guard and proceeds", () => {
  const pending = { desiredIsPlaying: false, requestedAtMs: 1000, expiresAtMs: 6000 };
  const result = evaluatePending(pending, room({ isPlaying: false }), 2000);
  assert.deepEqual(result, { action: "clear", notice: null });
});

test("a stale-playing state is skipped while the pause guard is live", () => {
  const pending = { desiredIsPlaying: false, requestedAtMs: 1000, expiresAtMs: 6000 };
  assert.equal(evaluatePending(pending, room({ isPlaying: true }), 2000).action, "skip");
  assert.equal(evaluatePending(pending, room({ isPlaying: true }), 6000).action, "clear", "budget expired");
});

test("track-change guard compares the room's current track id", () => {
  const pending = { desiredTrackId: "trk-2", requestedAtMs: 1000, expiresAtMs: 6000 };
  assert.equal(evaluatePending(pending, room({ currentIndex: 1 }), 2000).action, "clear");
  assert.equal(evaluatePending(pending, room({ currentIndex: 0 }), 2000).action, "skip");
  assert.equal(evaluatePending(pending, room({ queue: [] }), 2000).action, "skip", "missing track mismatches");
});

test("expiry announces only a failed track change after the notice delay", () => {
  const at = 1000;
  const trackPending = { desiredTrackId: "trk-2", requestedAtMs: at, expiresAtMs: at + PENDING_TIMEOUT_MS };
  const playPending = { desiredIsPlaying: false, requestedAtMs: at, expiresAtMs: at + PENDING_TIMEOUT_MS };
  const stale = room({ currentIndex: 0 }); // still not on trk-2
  const late = at + PENDING_TIMEOUT_MS + TRACK_CHANGE_NOTICE_MS;

  const announced = evaluatePending(trackPending, stale, late);
  assert.equal(announced.action, "clear");
  assert.ok(announced.notice, "late failed track change is announced");

  // The delay guard itself needs a pending that expires before it matures.
  const shortLived = { desiredTrackId: "trk-2", requestedAtMs: at, expiresAtMs: at + 500 };
  assert.equal(evaluatePending(shortLived, stale, at + 600).notice, null, "too soon to announce");
  assert.equal(evaluatePending(shortLived, stale, at + TRACK_CHANGE_NOTICE_MS).notice, announced.notice);
  assert.equal(evaluatePending(trackPending, room({ currentIndex: 1 }), late).notice, null, "matched → silent");
  assert.equal(evaluatePending(playPending, stale, late).notice, null, "play pendings never announce");
});

// ---- auto-advance detection ------------------------------------------------

test("the previous track ending within the margin is Spotify's own advance", () => {
  const progress = { uri: "spotify:track:A", positionMs: 100000, durationMs: 100000 };
  assert.equal(isAutoAdvance(progress, "spotify:track:A"), true);
  const atMargin = { uri: "spotify:track:A", positionMs: 100000 - AUTO_ADVANCE_MARGIN_MS, durationMs: 100000 };
  assert.equal(isAutoAdvance(atMargin, "spotify:track:A"), true, "boundary counts as ended");
  const earlier = { uri: "spotify:track:A", positionMs: 100000 - AUTO_ADVANCE_MARGIN_MS - 1, durationMs: 100000 };
  assert.equal(isAutoAdvance(earlier, "spotify:track:A"), false, "a skip never reaches the end");
});

test("unknown or mismatched progress counts as a user action", () => {
  assert.equal(isAutoAdvance(null, "spotify:track:A"), false);
  assert.equal(isAutoAdvance({ uri: "spotify:track:X", positionMs: 99999, durationMs: 100000 }, "spotify:track:A"), false);
  assert.equal(isAutoAdvance({ uri: "spotify:track:A", positionMs: 99999, durationMs: 0 }, "spotify:track:A"), false);
});

// ---- skip → room-track mapping ---------------------------------------------

test("a cached uri maps to a room track id only when the id is in the queue", () => {
  const cache = { "trk-2": "spotify:track:B" };
  const queue = [{ id: "trk-1" }, { id: "trk-2" }];
  assert.equal(trackIdForUri(cache, "spotify:track:B", queue), "trk-2");
  assert.equal(trackIdForUri(cache, "spotify:track:Z", queue), null, "not cached");
  assert.equal(trackIdForUri(cache, "spotify:track:B", [{ id: "trk-9" }]), null, "other room's cache entry");
  assert.equal(trackIdForUri(cache, "spotify:track:B", []), null);
  assert.equal(trackIdForUri(cache, null, queue), null);
});

test("duplicate cache entries resolve to the id actually in the queue", () => {
  const cache = { "trk-old": "spotify:track:B", "trk-2": "spotify:track:B" };
  const queue = [{ id: "trk-2" }];
  assert.equal(trackIdForUri(cache, "spotify:track:B", queue), "trk-2");
});
