/*
 * YumaPlayer (2026) | GPL-3.0 License | Contributors: see git history
 *
 * Pathfinder search transport: response mapping (extractTracks), typed
 * failures (toSearchError), and the Spicetify.GraphQL request contract —
 * pinned to a real captured searchTopResultsList response.
 */
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { extractTracks, searchTracks, toSearchError } from "../src/pathfinder.js";
import { pick } from "../src/scorer.js";

const fixture = JSON.parse(
  readFileSync(join(dirname(fileURLToPath(import.meta.url)), "searchfixtures", "search_top_results.json"), "utf8"),
);

/** Run fn with a stubbed Spicetify.GraphQL, restoring the global after. */
async function withGraphQl(request, fn) {
  const previous = globalThis.Spicetify;
  globalThis.Spicetify = {
    GraphQL: { Definitions: { searchTopResultsList: { name: "searchTopResultsList" } }, Request: request },
  };
  try {
    return await fn();
  } finally {
    globalThis.Spicetify = previous;
  }
}

test("extractTracks maps track wrappers into scorer candidates", () => {
  const tracks = extractTracks(fixture);
  assert.equal(tracks.length, 3);
  assert.deepEqual(tracks[0], {
    uri: "spotify:track:4PTG3Z6ehGkBFwjybzWkR8",
    name: "Never Gonna Give You Up",
    artists: [{ name: "Rick Astley" }],
    duration_ms: 213573,
    explicit: false,
  });
});

test("extractTracks keeps multi-artist credits and the explicit flag", () => {
  const tracks = extractTracks(fixture);
  assert.deepEqual(
    tracks[1].artists.map((artist) => artist.name),
    ["Nightcore", "Nightcore To The Moon", "Cover Me Maybe", "Phonk Me"],
  );
  assert.equal(tracks[2].explicit, true);
});

test("extractTracks drops album and playlist wrappers", () => {
  for (const track of extractTracks(fixture)) {
    assert.match(track.uri, /^spotify:track:/);
  }
});

test("an empty item list is an empty result, not an error", () => {
  assert.deepEqual(extractTracks({ data: { searchV2: { topResultsV2: { itemsV2: [] } } } }), []);
});

test("extractTracks throws on a malformed response instead of reading it as empty", () => {
  assert.throws(() => extractTracks({}), /Malformed Spotify search response/);
  assert.throws(() => extractTracks(undefined), /Malformed Spotify search response/);
});

test("extractTracks surfaces GraphQL errors[] from the payload", () => {
  assert.throws(
    () => extractTracks({ ...fixture, errors: [{ message: "query too expensive" }] }),
    /query too expensive/,
  );
});

test("extractTracks skips track wrappers that lack uri or name", () => {
  const items = fixture.data.searchV2.topResultsV2.itemsV2;
  const response = {
    data: {
      searchV2: {
        topResultsV2: {
          itemsV2: [
            { item: { __typename: "TrackResponseWrapper", data: { name: "no uri here" } } },
            { item: { __typename: "TrackResponseWrapper", data: { uri: "spotify:track:x" } } },
            items[0],
          ],
        },
      },
    },
  };
  const tracks = extractTracks(response);
  assert.equal(tracks.length, 1);
  assert.equal(tracks[0].uri, "spotify:track:4PTG3Z6ehGkBFwjybzWkR8");
});

test("toSearchError keeps the HTTP status and body detail for the retry path", () => {
  const error = toSearchError({
    status: 429,
    message: "",
    response: { body: { errors: [{ message: "slow down" }] } },
  });
  assert.equal(error.status, 429);
  assert.match(error.message, /HTTP 429/);
  assert.match(error.message, /slow down/);
});

test("toSearchError surfaces the client-side fallback reason", () => {
  const error = toSearchError({
    reason: 'Fallback query for "searchTopResultsList" is not available!',
    name: "FallbackError",
  });
  assert.equal(error.status, undefined);
  assert.match(error.message, /Fallback query/);
});

test("toSearchError degrades to the status when there is no detail", () => {
  const error = toSearchError({ status: 503, message: "" });
  assert.equal(error.status, 503);
  assert.match(error.message, /HTTP 503/);
});

test("searchTracks sends the query verbatim with the verified variable set", async () => {
  let captured;
  const tracks = await withGraphQl(
    async (definition, variables) => {
      assert.equal(definition, globalThis.Spicetify.GraphQL.Definitions.searchTopResultsList);
      captured = variables;
      return fixture;
    },
    () => searchTracks("never gonna give you up"),
  );
  assert.deepEqual(captured, {
    query: "never gonna give you up",
    limit: 50,
    offset: 0,
    numberOfTopResults: 50,
  });
  assert.equal(tracks.length, 3);
});

test("searchTracks falls back to the pinned definition when the registry has not loaded", async () => {
  let captured;
  const tracks = await withGraphQl(
    async (definition, variables) => {
      captured = definition;
      return fixture;
    },
    async () => {
      // Fresh client: the search page chunk never ran, so the registry entry is absent.
      globalThis.Spicetify.GraphQL.Definitions = {};
      return searchTracks("x");
    },
  );
  assert.deepEqual(captured, {
    name: "searchTopResultsList",
    operation: "query",
    sha256Hash: "dd78eaff943eba629ed70ee25517b9cea0dcaa41193e2592ae2727660b21892c",
  });
  assert.equal(tracks.length, 3);
});

test("searchTracks rejects with a typed error that keeps the 429 status", async () => {
  const failure = { status: 429, message: "", response: { body: { errors: [{ message: "slow down" }] } } };
  await assert.rejects(
    withGraphQl(
      async () => {
        throw failure;
      },
      () => searchTracks("x"),
    ),
    (error) => error.status === 429 && /slow down/.test(error.message),
  );
});

test("searchTracks propagates the client-side fallback reason, never an empty result", async () => {
  const failure = { reason: 'Fallback query for "searchTopResultsList" is not available!' };
  await assert.rejects(
    withGraphQl(
      async () => {
        throw failure;
      },
      () => searchTracks("x"),
    ),
    /Fallback query/,
  );
});

test("the mapped fixture candidates satisfy the scorer contract", () => {
  const decision = pick(
    { artist: "Rick Astley", title: "Never Gonna Give You Up", durationMs: 213573 },
    extractTracks(fixture),
  );
  assert.ok(decision.accepted, decision.reason);
  assert.equal(decision.accepted.uri, "spotify:track:4PTG3Z6ehGkBFwjybzWkR8");
});
