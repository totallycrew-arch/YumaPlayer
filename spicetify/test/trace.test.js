/*
 * YumaPlayer (2026) | GPL-3.0 License | Contributors: see git history
 *
 * Deterministic trace simulations of the v2 host→guest sync pipeline under
 * latency, jitter, burst delivery and dropouts — the JS counterpart of
 * :together's TogetherSyncTraceTest. Uses the real pure logic the Spicetify
 * extension ships (sync.js, planner.js, hoststate.js HostRevisionTracker).
 */
import test from "node:test";
import assert from "node:assert/strict";
import { HostRevisionTracker, HOST_POLL_INTERVAL_MS, IDLE_BROADCAST_INTERVAL_MS } from "../src/hoststate.js";
import { planApply } from "../src/planner.js";
import { TogetherClock } from "../src/sync.js";

const URI = "spotify:track:aaaaaaaaaaaaaaaaaaaaaa";
const TRACK_ID = "aaaaaaaaaaaaaaaaaaaaaa";

/** Deterministic mulberry32 PRNG so traces reproduce across runs. */
function makeRandom(seed) {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

class Link {
  constructor({ seed = 42, baseLatencyMs = 80, jitterMs = 40, dropEvery = 6, burstEvery = 9 } = {}) {
    this.random = makeRandom(seed);
    this.baseLatencyMs = baseLatencyMs;
    this.jitterMs = jitterMs;
    this.dropEvery = dropEvery;
    this.burstEvery = burstEvery;
    this.sent = 0;
  }

  /** Returns arrival time, or null when dropped. Bursts add extra queuing delay. */
  send(sentAtMs) {
    this.sent += 1;
    if (this.dropEvery > 0 && this.sent % this.dropEvery === 0) return null;
    const jitter = Math.round((this.random() * 2 - 1) * this.jitterMs);
    let delay = this.baseLatencyMs + jitter;
    if (this.burstEvery > 0 && this.sent % this.burstEvery === 0) delay += 1500;
    return sentAtMs + Math.max(1, delay);
  }
}

function syncedClock() {
  const clock = new TogetherClock();
  // RTT 80ms, server elapsed 40 at the midpoint 40 → zero offset, sampled.
  clock.onPong(0, 80, 40);
  assert.equal(clock.snapshot().hasSample, true);
  assert.equal(clock.snapshot().estimatedOffsetMs, 0);
  return clock;
}

function roomState({ revision, sentAtServerMs, positionMs, isPlaying = true }) {
  return {
    sessionId: "s",
    hostId: "h",
    queue: [{ id: TRACK_ID, title: "A", instanceId: "uid-a" }],
    currentIndex: 0,
    isPlaying,
    positionMs,
    repeatMode: 0,
    shuffleEnabled: false,
    sentAtElapsedRealtimeMs: sentAtServerMs,
    revision,
    sentAtServerMs,
  };
}

class SimulatedGuest {
  constructor({ clock, canAdjustSpeed = true } = {}) {
    this.clock = clock ?? syncedClock();
    this.canAdjustSpeed = canAdjustSpeed;
    this.lastAppliedSentAt = 0;
    this.lastRevision = -1;
    this.lastHostId = "";
    this.lastSentAtServerMs = 0;
    this.currentTrackId = null;
    this.uri = null;
    this.positionMs = 0;
    this.playing = false;
    this.rate = 1;
    this.lastUpdateMs = 0;
    this.initialized = false;
    this.hardSeeks = 0;
    this.hardSeekTimes = [];
    this.speedChanges = 0;
    this.appliedStates = 0;
  }

  advance(nowMs) {
    if (!this.initialized) {
      this.lastUpdateMs = Math.max(this.lastUpdateMs, nowMs);
      return;
    }
    const delta = Math.max(0, nowMs - this.lastUpdateMs);
    if (this.playing) this.positionMs += delta * this.rate;
    this.lastUpdateMs = Math.max(this.lastUpdateMs, nowMs);
  }

  receive(room, nowMs, { force = false } = {}) {
    this.advance(nowMs);
    const plan = planApply({
      room,
      local: {
        uri: this.uri,
        isPlaying: this.playing,
        progressMs: this.positionMs,
        isBuffering: false,
        playbackRate: this.rate,
      },
      currentTrackId: this.currentTrackId,
      resolution: { trackId: TRACK_ID, state: "resolved", uri: URI },
      lastAppliedSentAt: this.lastAppliedSentAt,
      lastRevision: this.lastRevision,
      lastHostId: this.lastHostId,
      lastSentAtServerMs: this.lastSentAtServerMs,
      clock: this.clock.snapshot(),
      nowMs,
      canAdjustSpeed: this.canAdjustSpeed,
      force,
    });
    if (plan.stale) return false;

    this.lastAppliedSentAt = Math.max(this.lastAppliedSentAt, room.sentAtElapsedRealtimeMs ?? 0);
    const revision = room.revision ?? 0;
    const hostId = room.hostId ?? "";
    const sentAtServerMs = room.sentAtServerMs ?? 0;
    if (revision > 0) {
      if (revision > this.lastRevision || hostId !== this.lastHostId) {
        this.lastRevision = revision;
        this.lastSentAtServerMs = sentAtServerMs;
      } else if (revision === this.lastRevision) {
        this.lastSentAtServerMs = Math.max(this.lastSentAtServerMs, sentAtServerMs);
      }
    } else {
      this.lastRevision = 0;
    }
    this.lastHostId = hostId;
    this.appliedStates += 1;

    for (const op of plan.ops) {
      switch (op.op) {
        case "switchTrack":
          this.currentTrackId = op.trackId;
          this.uri = op.uri;
          this.positionMs = op.targetMs;
          this.playing = op.shouldPlay;
          this.rate = 1;
          this.initialized = true;
          this.hardSeeks += 1;
          this.hardSeekTimes.push(nowMs);
          break;
        case "seek":
          this.positionMs = op.targetMs;
          this.hardSeeks += 1;
          this.hardSeekTimes.push(nowMs);
          break;
        case "play":
          this.playing = true;
          break;
        case "pause":
          this.playing = false;
          this.rate = 1;
          break;
        case "setSpeed":
          this.rate = op.speed;
          this.speedChanges += 1;
          break;
        case "resetSpeed":
          this.rate = 1;
          break;
        default:
          break;
      }
    }
    return true;
  }

  position(nowMs) {
    this.advance(nowMs);
    return this.positionMs;
  }
}

test("progress heartbeats over a lossy jittery bursty link never hard seek", () => {
  const link = new Link({ seed: 42, baseLatencyMs: 80, jitterMs: 40, dropEvery: 6, burstEvery: 9 });
  const guest = new SimulatedGuest({ canAdjustSpeed: false });
  const tracker = new HostRevisionTracker();
  const inFlight = [];
  let hostPosition = 0;
  let nextSendAt = 0;

  for (let now = 0; now <= 90_000; now += 10) {
    if (now % HOST_POLL_INTERVAL_MS === 0) {
      if (now > 0) hostPosition += HOST_POLL_INTERVAL_MS;
      const revision = tracker.observe(
        {
          anchorKey: "uid-a",
          isPlaying: true,
          repeatMode: 0,
          shuffleEnabled: false,
          queueSignature: "uid-a",
          positionMs: hostPosition,
        },
        now,
      );
      if (revision > 1 || now >= nextSendAt) {
        const state = roomState({ revision, sentAtServerMs: now, positionMs: hostPosition });
        const arrival = link.send(now);
        if (arrival !== null) inFlight.push({ arrivalMs: arrival, snapshot: state });
        nextSendAt = now + IDLE_BROADCAST_INTERVAL_MS;
      }
    }
    const ready = inFlight
      .filter((item) => item.arrivalMs <= now)
      .sort((a, b) => a.snapshot.sentAtServerMs - b.snapshot.sentAtServerMs);
    for (const item of ready) guest.receive(item.snapshot, now);
    for (const item of ready) inFlight.splice(inFlight.indexOf(item), 1);
  }

  // Only the very first load is allowed to seek; progress frames drift softly.
  assert.equal(guest.hardSeeks, 1);
  assert.ok(guest.appliedStates > 10, `applied ${guest.appliedStates} states`);
  const finalPosition = guest.position(90_000);
  assert.ok(
    Math.abs(finalPosition - hostPosition) < 2500,
    `guest stayed roughly in sync: ${finalPosition} vs ${hostPosition}`,
  );
});

test("capable players nudge speed instead of seeking on moderate progress drift", () => {
  const tracker = new HostRevisionTracker();
  const revision = tracker.observe(
    { anchorKey: "uid-a", isPlaying: true, repeatMode: 0, shuffleEnabled: false, queueSignature: "uid-a", positionMs: 0 },
    0,
  );
  const guest = new SimulatedGuest({ canAdjustSpeed: true });
  guest.receive(roomState({ revision, sentAtServerMs: 0, positionMs: 0 }), 1000);
  // Progress heartbeat 1s later: local 1000ms vs target 1800ms → 800ms ahead → nudge.
  const ok = guest.receive(roomState({ revision, sentAtServerMs: 1000, positionMs: 1000 }), 1800);
  assert.equal(ok, true);
  assert.equal(guest.hardSeeks, 1);
  assert.equal(guest.speedChanges, 1);
  assert.ok(guest.rate > 1 && guest.rate <= 1.03);
});

test("dropped host link freewheels, then an intent change snaps hard", () => {
  const tracker = new HostRevisionTracker();
  const guest = new SimulatedGuest({ canAdjustSpeed: true });

  let revision = tracker.observe(
    { anchorKey: "uid-a", isPlaying: true, repeatMode: 0, shuffleEnabled: false, queueSignature: "uid-a", positionMs: 0 },
    0,
  );
  guest.receive(roomState({ revision, sentAtServerMs: 0, positionMs: 0 }), 0);
  assert.equal(guest.hardSeeks, 1);

  // Host link dies at t=1000. Guest keeps playing on its own timeline.
  const beforeOutage = guest.position(1000);
  const afterOutage = guest.position(41_000);
  assert.equal(afterOutage, beforeOutage + 40_000);

  // Host recovers at t=42_000 after pausing at 3_000ms (revision bump).
  revision = tracker.observe(
    { anchorKey: "uid-a", isPlaying: false, repeatMode: 0, shuffleEnabled: false, queueSignature: "uid-a", positionMs: 3000 },
    42_000,
  );
  assert.ok(revision > 1);
  const applied = guest.receive(
    roomState({ revision, sentAtServerMs: 42_000, positionMs: 3000, isPlaying: false }),
    42_100,
  );
  assert.equal(applied, true);
  assert.equal(guest.hardSeeks, 2);
  assert.equal(guest.position(42_100), 3000);
  assert.equal(guest.playing, false);
});

test("out-of-order burst delivery drops older revisions without seeking", () => {
  const guest = new SimulatedGuest({ canAdjustSpeed: false });
  guest.receive(roomState({ revision: 1, sentAtServerMs: 0, positionMs: 0 }), 0);
  assert.equal(guest.hardSeeks, 1);

  // Newest state overtakes older frames in the same burst.
  guest.receive(roomState({ revision: 3, sentAtServerMs: 2000, positionMs: 2000 }), 2200);
  const afterNewest = guest.position(2200);
  assert.equal(guest.hardSeeks, 2);
  assert.equal(guest.appliedStates, 2);

  const olderRevision = guest.receive(roomState({ revision: 2, sentAtServerMs: 1500, positionMs: 1500 }), 2200);
  const olderSameRevision = guest.receive(roomState({ revision: 3, sentAtServerMs: 1900, positionMs: 1900 }), 2200);
  assert.equal(olderRevision, false);
  assert.equal(olderSameRevision, false);
  assert.equal(guest.appliedStates, 2);
  assert.equal(guest.hardSeeks, 2);
  assert.equal(guest.position(2200), afterNewest);
});
