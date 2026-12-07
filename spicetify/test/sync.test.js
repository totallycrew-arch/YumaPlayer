import test from "node:test";
import assert from "node:assert/strict";
import {
  ONLINE_DELIVERY_MS,
  isStaleRoomState,
  shouldSeekForDrift,
  targetPositionMs,
} from "../src/sync.js";

const room = (overrides = {}) => ({
  isPlaying: false,
  positionMs: 60000,
  sentAtElapsedRealtimeMs: 1000,
  ...overrides,
});

test("paused target is the raw host position", () => {
  assert.equal(targetPositionMs(room({ isPlaying: false, positionMs: 60000 })), 60000);
});

test("playing target adds the fixed online delivery estimate", () => {
  assert.equal(
    targetPositionMs(room({ isPlaying: true, positionMs: 60000 })),
    60000 + ONLINE_DELIVERY_MS,
  );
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
