import test from "node:test";
import assert from "node:assert/strict";
import {
  artistParts,
  canonicalArtist,
  canonicalTitle,
  containsRun,
  jaroWinklerSimilarity,
} from "../src/matcher.js";

test("canonicalTitle strips parentheticals and feat suffixes, lowercases", () => {
  assert.equal(canonicalTitle("Song (feat. Someone)"), "song");
  assert.equal(canonicalTitle("Song [Remix]"), "song");
  assert.equal(canonicalTitle("Song ft. Someone"), "song");
  assert.equal(canonicalTitle("  Spaced   Out  "), "spaced   out");
});

test("canonicalArtist splits separators, lowercases and sorts parts", () => {
  assert.equal(canonicalArtist("B, A & C"), "a, b, c");
  assert.equal(canonicalArtist("PSY"), "psy");
  assert.equal(canonicalArtist("A / B"), "a, b");
});

test("jaroWinklerSimilarity is exact for identical and empty strings", () => {
  assert.equal(jaroWinklerSimilarity("same", "same"), 1);
  // Kotlin parity: equality is checked before emptiness, so ("","") is 1.0.
  assert.equal(jaroWinklerSimilarity("", ""), 1);
  assert.equal(jaroWinklerSimilarity("abc", ""), 0);
});

test("jaroWinklerSimilarity applies the prefix bonus deterministically", () => {
  // jaro("abcd","abce") = (3/4 + 3/4 + 3/3)/3 = 0.8333..., prefix 3
  const score = jaroWinklerSimilarity("abcd", "abce");
  assert.ok(Math.abs(score - (5 / 6 + 0.3 * (1 - 5 / 6)) ) < 1e-9, `got ${score}`);
  assert.ok(jaroWinklerSimilarity("abcd", "wxyz") < score);
});

test("artistParts normalises to letters/digits and drops short parts", () => {
  assert.deepEqual(artistParts("Kairiki bear"), ["kairikibear"]);
  assert.deepEqual(artistParts("Ab, Kairiki bear"), ["ab", "kairikibear"]);
  assert.deepEqual(artistParts("x, ab"), ["ab"]);
  assert.deepEqual(artistParts("HOYO-MiX feat. Aimer"), ["hoyomix", "aimer"]);
});

test("containsRun finds contiguous token runs only", () => {
  assert.ok(containsRun(["the", "artist", "name"], ["artist", "name"]));
  assert.ok(!containsRun(["the", "artist", "name"], ["name", "artist"]));
  assert.ok(!containsRun(["artist"], ["artist", "name"]));
  assert.ok(!containsRun([], []));
});
