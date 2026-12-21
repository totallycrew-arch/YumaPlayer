import test from "node:test";
import assert from "node:assert/strict";
import {
  HARD_SEEK_THRESHOLD_MS,
  MAX_SPEED_NUDGE,
  ONLINE_DELIVERY_MS,
  SOFT_DRIFT_START_MS,
  SOFT_DRIFT_STOP_MS,
  TogetherClock,
  deliveryAgeMs,
  driftAction,
  isDiscontinuity,
  isStaleRoomState,
  isStaleState,
  shouldSeekForDrift,
  targetPositionMs,
} from "../src/sync.js";

const room = (overrides = {}) => ({
  isPlaying: false,
  positionMs: 60000,
  sentAtElapsedRealtimeMs: 1000,
  ...overrides,
});

const synced = (offsetMs = 0) => ({ estimatedOffsetMs: offsetMs, estimatedRttMs: 40, hasSample: true });

test("paused target is the raw host position", () => {
  assert.equal(targetPositionMs(room({ isPlaying: false, positionMs: 60000 })), 60000);
});

test("playing target adds the fixed online delivery estimate before clock sync", () => {
  assert.equal(
    targetPositionMs(room({ isPlaying: true, positionMs: 60000 }), null),
    60000 + ONLINE_DELIVERY_MS,
  );
});

test("playing target uses relay server time once the clock is synced", () => {
  const state = room({ isPlaying: true, positionMs: 60000, sentAtServerMs: 10_000 });
  // Estimated server now = 17_000 + 5_000 = 22_000; age clamps to MAX_REMOTE_AGE_MS (10s).
  assert.equal(targetPositionMs(state, synced(5_000), 17_000), 60_000 + 10_000);
  // Estimated server now = 12_000 + 5_000 = 17_000 → age 7s.
  assert.equal(targetPositionMs(state, synced(5_000), 12_000), 60_000 + 7_000);
});

test("delivery age clamps to 0..10s and falls back when not synced", () => {
  assert.equal(deliveryAgeMs(room({ sentAtServerMs: 20_000 }), synced(0), 10_000), 0);
  assert.equal(deliveryAgeMs(room({ sentAtServerMs: 1_000 }), synced(0), 50_000), 10_000);
  assert.equal(deliveryAgeMs(room({ sentAtServerMs: 1_000 }), synced(1_000), 10_000), 10_000);
  assert.equal(deliveryAgeMs(room({ sentAtServerMs: 10_000 }), { hasSample: false }, 10_000), ONLINE_DELIVERY_MS);
});

test("negative host positions clamp to zero", () => {
  assert.equal(targetPositionMs(room({ positionMs: -500 })), 0);
});

test("drift thresholds: 1200ms playing, 150ms paused (boundaries inclusive)", () => {
  assert.ok(!shouldSeekForDrift(0, 1200, true));
  assert.ok(shouldSeekForDrift(0, 1201, true));
  assert.ok(!shouldSeekForDrift(150, 0, false));
  assert.ok(shouldSeekForDrift(151, 0, false));
});

test("staleness: same or older sentAt is stale, newer is not", () => {
  assert.ok(isStaleRoomState(1000, 1000));
  assert.ok(isStaleRoomState(999, 1000));
  assert.ok(!isStaleRoomState(1001, 1000));
});

test("first apply (lastApplied 0) and force are never stale", () => {
  assert.ok(!isStaleRoomState(1000, 0));
  assert.ok(!isStaleRoomState(1000, 1000, true));
  assert.ok(!isStaleRoomState(0, 0));
});

test("revision ordering rejects old revisions and duplicate server timestamps", () => {
  const state = (revision, sentAtServerMs) => ({
    hostId: "h",
    revision,
    sentAtServerMs,
    sentAtElapsedRealtimeMs: 100,
  });
  const opts = { lastRevision: 3, lastHostId: "h", lastSentAtServerMs: 2000 };
  assert.equal(isStaleState(state(2, 2500), opts), true, "older revision");
  assert.equal(isStaleState(state(3, 2000), opts), true, "duplicate sample");
  assert.equal(isStaleState(state(3, 2001), opts), false, "newer sample same revision");
  assert.equal(isStaleState(state(4, 1000), opts), false, "newer revision");
  assert.equal(isStaleState(state(2, 2500), { ...opts, lastHostId: "other" }), false, "host change");
  assert.equal(isStaleState(state(2, 2500), { ...opts, force: true }), false);
});

test("discontinuity detects revision or host changes and first state", () => {
  const state = { hostId: "h", revision: 5 };
  assert.equal(isDiscontinuity(state, 5, "h"), false);
  assert.equal(isDiscontinuity({ ...state, revision: 6 }, 5, "h"), true);
  assert.equal(isDiscontinuity(state, 5, "other"), true);
  assert.equal(isDiscontinuity(state, -1, "h"), true);
  assert.equal(isDiscontinuity(state, 5, "h", true), true);
  assert.equal(isDiscontinuity({ ...state, revision: 0 }, 0, "h"), true);
});

test("drift action deadband, speed nudge, reset and hard seek", () => {
  assert.deepEqual(driftAction(100_000, 100_000 + SOFT_DRIFT_STOP_MS, true, true), { kind: "reset" });
  assert.deepEqual(driftAction(100_000, 100_000 + SOFT_DRIFT_START_MS - 1, true, true), { kind: "none" });
  const speedUp = driftAction(100_000, 100_500, true, true);
  assert.equal(speedUp.kind, "speed");
  assert.ok(Math.abs(speedUp.speed - (1 + MAX_SPEED_NUDGE)) < 1e-6);
  const slowDown = driftAction(100_500, 100_000, true, true);
  assert.ok(Math.abs(slowDown.speed - (1 - MAX_SPEED_NUDGE)) < 1e-6);
  assert.deepEqual(driftAction(100_000, 100_500, true, false), { kind: "none" }, "seek-only player");
  assert.deepEqual(driftAction(100_000, 100_000 + HARD_SEEK_THRESHOLD_MS, true, true), {
    kind: "seek",
    targetMs: 103_000,
  });
  assert.deepEqual(driftAction(100_000, 105_000, false, true), { kind: "none" }, "paused");
  assert.deepEqual(driftAction(100_000, 105_000, true, true, true), { kind: "none" }, "buffering");
});

test("TogetherClock picks the lowest-RTT sample and resets cleanly", () => {
  const clock = new TogetherClock();
  clock.onPong(1000, 1100, 10_050); // rtt 100, mid 1050 -> offset 9000
  clock.onPong(1000, 3000, 11_000); // queued sample, rtt 2000
  const snapshot = clock.snapshot();
  assert.equal(snapshot.hasSample, true);
  assert.equal(snapshot.estimatedOffsetMs, 9000);
  // Smoothed RTT (alpha 0.15): 100 + (2000 - 100) * 0.15 = 385.
  assert.equal(snapshot.estimatedRttMs, 385);
  clock.reset();
  assert.equal(clock.snapshot().hasSample, false);
});
