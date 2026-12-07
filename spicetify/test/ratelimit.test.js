import test from "node:test";
import assert from "node:assert/strict";
import { createRateLimiter } from "../src/ratelimit.js";

test("the first search runs immediately", () => {
  const limiter = createRateLimiter({ minIntervalMs: 1000 });
  assert.equal(limiter.delayFor(1000), 0);
});

test("the min interval spaces consecutive searches", () => {
  const limiter = createRateLimiter({ minIntervalMs: 1000 });
  limiter.markStarted(1000);
  assert.equal(limiter.delayFor(1500), 500);
  assert.equal(limiter.delayFor(2000), 0);
  assert.equal(limiter.delayFor(2500), 0);
});

test("429 arms a cooldown that delays even a fresh search", () => {
  const limiter = createRateLimiter({ minIntervalMs: 1000, cooldowns: [15000, 45000] });
  assert.equal(limiter.penalize(0), 15000);
  assert.equal(limiter.delayFor(1000), 14000);
  assert.equal(limiter.delayFor(15000), 0);
});

test("consecutive 429s grow the cooldown, capped at the last entry", () => {
  const limiter = createRateLimiter({ cooldowns: [15000, 45000] });
  assert.equal(limiter.penalize(0), 15000);
  assert.equal(limiter.penalize(20000), 45000);
  assert.equal(limiter.penalize(70000), 45000);
  assert.equal(limiter.delayFor(70000), 45000);
});

test("a successful search ends the streak so the next 429 starts small", () => {
  const limiter = createRateLimiter({ cooldowns: [15000, 45000] });
  limiter.penalize(0);
  limiter.reset();
  assert.equal(limiter.penalize(20000), 15000);
});

test("the cooldown dominates the min interval", () => {
  const limiter = createRateLimiter({ minIntervalMs: 1000, cooldowns: [15000] });
  limiter.penalize(0);
  limiter.markStarted(0);
  assert.equal(limiter.delayFor(14000), 1000);
});
