/*
 * YumaPlayer (2026) | GPL-3.0 License | Contributors: see git history
 *
 * REST calls to the relay — the JS counterpart of :together's
 * TogetherOnlineApi (same endpoints, payload shapes and error mapping).
 * Browser clients authenticate with the bearer token in settings; WebSocket
 * auth additionally uses ?token= because browsers cannot set WS headers.
 */

const DEFAULT_SETTINGS = {
  allowGuestsToAddTracks: true,
  allowGuestsToControlPlayback: false,
  requireHostApprovalToJoin: false,
};

function v1Base(serverUrl) {
  const trimmed = String(serverUrl ?? "").trim().replace(/\/+$/, "");
  if (!trimmed) {
    throw new Error("Relay server URL is missing — set it in Music Together settings");
  }
  if (!/^https?:\/\//i.test(trimmed)) {
    throw new Error("Relay server URL must start with http:// or https://");
  }
  return trimmed.endsWith("/v1") ? trimmed : `${trimmed}/v1`;
}

async function postJson(url, body, bearerToken, { attempts = 2 } = {}) {
  if (!bearerToken) throw new Error("Together token is missing — set it in Music Together settings");
  let lastError = null;
  for (let attempt = 1; attempt <= attempts; attempt++) {
    try {
      const response = await fetch(url, {
        method: "POST",
        headers: { Authorization: `Bearer ${bearerToken}`, "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
      const text = await response.text();
      if (!response.ok) throw new Error(mapHttpError(response.status, text));
      return JSON.parse(text);
    } catch (error) {
      lastError = error;
      // Retry only transport failures (fetch TypeError), never HTTP errors —
      // mirrors TogetherOnlineApi.isRetryable (timeout/connect/IO).
      const isTransportFailure = error instanceof TypeError;
      if (!isTransportFailure || attempt === attempts) throw error;
      await new Promise((resolve) => setTimeout(resolve, 800 * attempt));
    }
  }
  throw lastError;
}

/** Mirror of TogetherOnlineApi.errorMessageFromResponse. */
function mapHttpError(status, text) {
  let specific = null;
  try {
    const parsed = JSON.parse(text);
    if (typeof parsed.error === "string" && parsed.error.trim()) specific = parsed.error.trim();
  } catch {
    // Non-JSON error body: fall through to the status mapping.
  }
  if (specific) return specific;
  if (status === 400) return "Bad request";
  if (status === 401) return "Unauthorized";
  if (status === 403) return "Forbidden";
  if (status === 404) return "Session not found";
  if (status === 429) return "Too many requests, please try again later";
  if (status >= 500) return `Server error (${status})`;
  return `Unexpected response (${status})`;
}

/** POST /v1/together/sessions — returns {sessionId, code, hostKey, guestKey, wsUrl, settings}. */
export function createSession({ serverUrl, bearerToken }, hostDisplayName, settings = DEFAULT_SETTINGS) {
  return postJson(
    `${v1Base(serverUrl)}/together/sessions`,
    { hostDisplayName, settings },
    bearerToken,
  );
}

/** POST /v1/together/sessions/resolve — returns {sessionId, guestKey, wsUrl, settings}. */
export function resolveCode({ serverUrl, bearerToken }, code) {
  return postJson(
    `${v1Base(serverUrl)}/together/sessions/resolve`,
    { code: code.trim() },
    bearerToken,
  );
}
