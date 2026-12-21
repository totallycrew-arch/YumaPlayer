import test from "node:test";
import assert from "node:assert/strict";
import { planApply } from "../src/planner.js";

const TRACK = { id: "yt-1", title: "Song", artists: ["Artist"], durationSec: 200 };

function room(overrides = {}) {
  return {
    sessionId: "sess-1",
    hostId: "host",
    queue: [TRACK],
    currentIndex: 0,
    isPlaying: true,
    positionMs: 60000,
    sentAtElapsedRealtimeMs: 1000,
    revision: 1,
    sentAtServerMs: 1000,
    ...overrides,
  };
}

function local(overrides = {}) {
  return { uri: "spotify:track:aaa", isPlaying: true, progressMs: 60350, ...overrides };
}

const RESOLVED = { trackId: "yt-1", state: "resolved", uri: "spotify:track:aaa" };

function plan(overrides = {}) {
  return planApply({
    room: room(),
    local: local(),
    currentTrackId: "yt-1",
    resolution: RESOLVED,
    lastAppliedSentAt: 0,
    lastRevision: 0,
    lastHostId: "host",
    lastSentAtServerMs: 0,
    clock: { estimatedOffsetMs: 0, hasSample: true },
    nowMs: 1350,
    ...overrides,
  });
}

test("first state on an unresolvable track starts resolution", () => {
  const result = plan({
    currentTrackId: null,
    resolution: { trackId: null, state: "idle", uri: null },
  });
  assert.deepEqual(result.ops, [{ op: "resolve", track: TRACK }]);
  assert.equal(result.stale, false);
});

test("resolution in flight waits without issuing ops", () => {
  const result = plan({
    currentTrackId: null,
    resolution: { trackId: "yt-1", state: "pending", uri: null },
  });
  assert.deepEqual(result.ops, []);
});

test("failed resolution never retries the same track silently", () => {
  const result = plan({
    currentTrackId: null,
    resolution: { trackId: "yt-1", state: "failed", uri: null },
  });
  assert.deepEqual(result.ops, []);
});

test("resolved new track switches with target position and play flag", () => {
  const result = plan({ currentTrackId: null, resolution: RESOLVED });
  assert.deepEqual(result.ops, [
    { op: "switchTrack", trackId: "yt-1", uri: "spotify:track:aaa", targetMs: 60350, shouldPlay: true },
  ]);
});

test("resolution belonging to another track triggers re-resolution", () => {
  const result = plan({
    currentTrackId: null,
    resolution: { trackId: "yt-OTHER", state: "resolved", uri: "spotify:track:bbb" },
  });
  assert.deepEqual(result.ops, [{ op: "resolve", track: TRACK }]);
});

test("applied track in sync issues no ops", () => {
  const result = plan({ lastRevision: 1, lastHostId: "host", lastSentAtServerMs: 900 });
  assert.deepEqual(result.ops, []);
});

test("applied track on a new revision seeks to the target (hard sync point)", () => {
  const result = plan({ local: local({ progressMs: 55000 }), lastRevision: 1, lastHostId: "host", lastSentAtServerMs: 900 });
  assert.deepEqual(result.ops, [{ op: "seek", targetMs: 60350 }]);
});

test("progress drift on the same revision uses the soft deadband", () => {
  const base = { lastRevision: 1, lastHostId: "host", lastSentAtServerMs: 900 };
  const inBand = plan({ ...base, local: local({ progressMs: 60200 }) });
  assert.deepEqual(inBand.ops, [], "50ms drift ignored");
  const seekOnly = plan({ ...base, canAdjustSpeed: false, local: local({ progressMs: 59000 }) });
  assert.deepEqual(seekOnly.ops, [], "seek-only fallback leaves small drift alone");
  const nudged = plan({ ...base, canAdjustSpeed: true, local: local({ progressMs: 59000 }) });
  assert.equal(nudged.ops[0].op, "setSpeed");
  assert.ok(nudged.ops[0].speed > 1 && nudged.ops[0].speed <= 1.03);
  const hardSeek = plan({ ...base, local: local({ progressMs: 55000 }) });
  assert.deepEqual(hardSeek.ops, [{ op: "seek", targetMs: 60350 }]);
  const buffering = plan({ ...base, local: local({ progressMs: 55000, isBuffering: true }) });
  assert.deepEqual(buffering.ops, [], "never correct while buffering");
});

test("new revision with unchanged position only applies play/pause if needed", () => {
  const result = plan({
    lastRevision: 1,
    lastHostId: "host",
    lastSentAtServerMs: 900,
    room: room({ revision: 2, sentAtServerMs: 1200, positionMs: 60000 }),
    local: local({ progressMs: 60350 }),
    nowMs: 1550,
  });
  assert.deepEqual(result.ops, []);
});

test("applied paused room pauses local playback", () => {
  const result = plan({
    room: room({ isPlaying: false }),
    local: local({ progressMs: 60000 }),
    lastRevision: 1,
    lastHostId: "host",
    lastSentAtServerMs: 900,
  });
  assert.deepEqual(result.ops, [{ op: "pause" }]);
});

test("applied playing room resumes paused local playback", () => {
  const result = plan({
    local: local({ isPlaying: false, progressMs: 60350 }),
    lastRevision: 1,
    lastHostId: "host",
    lastSentAtServerMs: 900,
  });
  assert.deepEqual(result.ops, [{ op: "play" }]);
});

test("locally diverged track switches back to the room track", () => {
  const result = plan({ local: local({ uri: "spotify:track:zzz" }) });
  assert.equal(result.ops[0].op, "switchTrack");
  assert.equal(result.ops[0].uri, "spotify:track:aaa");
});

test("stale room states are dropped", () => {
  const legacy = room({ revision: 0, sentAtElapsedRealtimeMs: 1000 });
  const result = plan({ room: legacy, lastAppliedSentAt: 5000, lastRevision: 0, lastHostId: "host" });
  assert.deepEqual(result.ops, []);
  assert.equal(result.stale, true);
  const v2Stale = plan({
    lastRevision: 2,
    lastHostId: "host",
    lastSentAtServerMs: 2000,
    room: room({ revision: 1, sentAtServerMs: 1000 }),
  });
  assert.equal(v2Stale.stale, true);
});

test("force re-applies a state with an unchanged sentAt", () => {
  const result = plan({ lastAppliedSentAt: 1000, force: true });
  assert.equal(result.stale, false);
});

test("empty queue issues nothing", () => {
  const result = plan({ room: room({ queue: [] }) });
  assert.deepEqual(result.ops, []);
});

test("host paused at track end never restarts the finished track", () => {
  const result = plan({
    room: room({ isPlaying: false, positionMs: 199000 }),
    local: local({ isPlaying: false, progressMs: 199000 }),
    lastRevision: 1,
    lastHostId: "host",
    lastSentAtServerMs: 900,
  });
  assert.deepEqual(result.ops, []);
});

test("host paused at track end still pauses our own still-playing track", () => {
  const result = plan({
    room: room({ isPlaying: false, positionMs: 199000 }),
    local: local({ isPlaying: true, progressMs: 199000 }),
    lastRevision: 1,
    lastHostId: "host",
    lastSentAtServerMs: 900,
  });
  assert.deepEqual(result.ops, [{ op: "pause" }]);
});
