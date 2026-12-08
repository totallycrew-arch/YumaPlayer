/*
 * YumaPlayer (2026) | GPL-3.0 License | Contributors: see git history
 *
 * The extension ships with no default relay, so an unconfigured URL must fail
 * with an actionable message instead of a relative fetch or a cryptic error.
 */
import assert from "node:assert/strict";
import test from "node:test";

import { createSession, resolveCode } from "../src/api.js";

const settings = (serverUrl) => ({ serverUrl, bearerToken: "token" });

test("missing relay URL fails with settings hint", () => {
  assert.throws(() => createSession(settings(""), "me"), /Relay server URL is missing/);
  assert.throws(() => resolveCode(settings("   "), "AB12CD"), /Relay server URL is missing/);
});

test("relay URL without a scheme is rejected", () => {
  assert.throws(() => createSession(settings("together.example.com"), "me"), /must start with http/);
});

test("v1 suffix is not duplicated", async () => {
  const calls = [];
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (url) => {
    calls.push(url);
    return { ok: true, text: async () => "{}" };
  };
  try {
    await createSession(settings("https://relay.example/v1/"), "me");
    await resolveCode(settings("https://relay.example"), "AB12CD");
  } finally {
    globalThis.fetch = originalFetch;
  }
  assert.deepEqual(calls, [
    "https://relay.example/v1/together/sessions",
    "https://relay.example/v1/together/sessions/resolve",
  ]);
});
