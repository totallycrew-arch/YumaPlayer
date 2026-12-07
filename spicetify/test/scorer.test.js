import test from "node:test";
import assert from "node:assert/strict";
import { passesGeneric, pick, versionConflict } from "../src/scorer.js";

const track = (overrides = {}) => ({
  artist: "Rick Astley",
  title: "Never Gonna Give You Up",
  durationMs: 213000,
  ...overrides,
});

const candidate = (overrides = {}) => ({
  name: "Never Gonna Give You Up",
  artists: [{ name: "Rick Astley" }],
  duration_ms: 213000,
  explicit: false,
  ...overrides,
});

test("duration gate rejects candidates beyond ±5 seconds", () => {
  assert.ok(passesGeneric(track(), "Never Gonna Give You Up", ["Rick Astley"], 213000));
  assert.ok(!passesGeneric(track(), "Never Gonna Give You Up", ["Rick Astley"], 219000));
});

test("title gate rejects unrelated titles", () => {
  assert.ok(!passesGeneric(track(), "Completely Different Song", ["Rick Astley"], 213000));
});

test("artist gate rejects candidates without artist evidence", () => {
  assert.ok(!passesGeneric(track(), "Never Gonna Give You Up", ["Some Cover Band"], 213000));
});

test("versionConflict fires only when exactly one side carries the marker", () => {
  assert.ok(versionConflict("Starboy", "Starboy (Live)"));
  assert.ok(versionConflict("Starboy (Live)", "Starboy"));
  assert.ok(!versionConflict("Starboy", "Starboy"));
  assert.ok(!versionConflict("Starboy (Live)", "Starboy Live"));
});

test("version conflict rejects live/cover variants inside passesGeneric", () => {
  assert.ok(!passesGeneric(track(), "Never Gonna Give You Up (Live)", ["Rick Astley"], 213000));
});

test("pick chooses the closest-duration credited candidate", () => {
  const result = pick(track(), [
    candidate({ duration_ms: 217000 }),
    candidate({ duration_ms: 214000 }),
  ]);
  assert.equal(result.reason, "accepted");
  assert.equal(result.accepted.duration_ms, 214000);
});

test("pick prefers the higher title similarity when durations tie", () => {
  const result = pick(track(), [
    candidate({ name: "Never Gonna Give You Upz", duration_ms: 213000 }),
    candidate({ name: "Never Gonna Give You Up", duration_ms: 213000 }),
  ]);
  assert.equal(result.accepted.name, "Never Gonna Give You Up");
});

test("pick rejects ambiguity when the best candidate is not clearly ahead", () => {
  const t = track({ artist: "Nobody's Special", title: "Song", durationMs: 200000 });
  const result = pick(t, [
    candidate({ name: "Song X", artists: [{ name: "Nobodys Special" }], duration_ms: 197000 }),
    candidate({ name: "Song Y", artists: [{ name: "Nobody's Special" }], duration_ms: 196000 }),
  ]);
  assert.equal(result.accepted, null);
  assert.equal(result.reason, "ambiguous");
});

test("a lone slightly-off candidate still passes when no rival exists", () => {
  const t = track({ artist: "Nobody's Special", title: "Song", durationMs: 200000 });
  const result = pick(t, [
    candidate({ name: "Song X", artists: [{ name: "Nobodys Special" }], duration_ms: 197000 }),
  ]);
  assert.equal(result.reason, "accepted");
  assert.equal(result.accepted.name, "Song X");
});

test("cross-script artist evidence accepts CJK track with Latin candidate credit", () => {
  const t = track({ artist: "須田景凪", title: "宿命", durationMs: 200000 });
  const result = pick(t, [
    candidate({ name: "宿命", artists: [{ name: "Keina Suda" }], duration_ms: 200000 }),
  ]);
  assert.equal(result.reason, "accepted");
});

test("no safe match yields an explicit failure, never a wrong pick", () => {
  const result = pick(track(), [
    candidate({ duration_ms: 300000 }),
    candidate({ name: "Something Else Entirely", duration_ms: 213000 }),
  ]);
  assert.equal(result.accepted, null);
  assert.equal(result.reason, "no candidate passed gates");
});
