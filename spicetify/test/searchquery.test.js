import test from "node:test";
import assert from "node:assert/strict";
import { buildSearchAttempts, cleanTitleForSearch } from "../src/searchquery.js";

test("first attempt is the production query: raw title then space-joined artists", () => {
  const attempts = buildSearchAttempts({ title: "Never Gonna Give You Up", artists: ["Rick Astley"] });
  assert.equal(attempts[0], "Never Gonna Give You Up Rick Astley");
});

test("video-noise titles yield a stripped second attempt and bare title", () => {
  const attempts = buildSearchAttempts({ title: "Song (Official Video)", artists: ["A"] });
  assert.deepEqual(attempts, ["Song (Official Video) A", "Song A", "Song"]);
});

test("cleaning strips video, lyric and audio suffixes", () => {
  assert.equal(cleanTitleForSearch("Song (Official Video)"), "Song");
  assert.equal(cleanTitleForSearch("Song (Official Audio)"), "Song");
  assert.equal(cleanTitleForSearch("Song (Lyric Video)"), "Song");
  assert.equal(cleanTitleForSearch("Song (Lyrics)"), "Song");
  assert.equal(cleanTitleForSearch("Song (Visualizer)"), "Song");
});

test("cleaning strips feat credits, brackets and version noise", () => {
  assert.equal(cleanTitleForSearch("Song (feat. Someone)"), "Song");
  assert.equal(cleanTitleForSearch("Song [MV]"), "Song");
  assert.equal(cleanTitleForSearch("Song (2011 Remaster)"), "Song");
  assert.equal(cleanTitleForSearch("Song (Remix)"), "Song");
  assert.equal(cleanTitleForSearch("Song (Live)"), "Song");
});

test("cleaning keeps letters and digits in every script", () => {
  assert.equal(cleanTitleForSearch("宿命 (Official Video)"), "宿命");
  assert.equal(cleanTitleForSearch("RPG Vol.2"), "RPG Vol2");
  assert.equal(cleanTitleForSearch("Don't Stop (Live)"), "Dont Stop");
});

test("attempts dedupe when cleaning changes nothing", () => {
  const attempts = buildSearchAttempts({ title: "Plain Song", artists: ["A"] });
  assert.deepEqual(attempts, ["Plain Song A", "Plain Song"]);
});

test("missing artists collapse to title-only attempts", () => {
  const attempts = buildSearchAttempts({ title: "Song (Official Video)", artists: [] });
  assert.deepEqual(attempts, ["Song (Official Video)", "Song"]);
});

test("blank artists entries are dropped, not searched", () => {
  const attempts = buildSearchAttempts({ title: "Song", artists: ["", "  "] });
  assert.deepEqual(attempts, ["Song"]);
});

test("a blank track yields no attempts", () => {
  assert.deepEqual(buildSearchAttempts({ title: "  ", artists: ["", " "] }), []);
});
