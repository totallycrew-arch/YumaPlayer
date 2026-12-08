/*
 * YumaPlayer (2026) | GPL-3.0 License | Contributors: see git history
 *
 * Extension settings persisted through Spicetify.LocalStorage. The bearer
 * token is entered by the user here (YUMA_RULES §6: never in source).
 */

const STORAGE_KEY = "yuma-together:settings";

// No default relay: the extension ships without pointing at anyone's server.
// Users enter their own relay URL (self-hosted, see server/README.md) once; it
// is persisted in Spicetify.LocalStorage and survives updates.
const DEFAULTS = {
  serverUrl: "",
  bearerToken: "",
  displayName: "",
};

/** @returns {{serverUrl: string, bearerToken: string, displayName: string}} */
export function loadSettings() {
  try {
    const raw = Spicetify.LocalStorage.get(STORAGE_KEY);
    if (!raw) return { ...DEFAULTS };
    const parsed = JSON.parse(raw);
    return {
      serverUrl: typeof parsed.serverUrl === "string" && parsed.serverUrl.trim()
        ? parsed.serverUrl.trim().replace(/\/+$/, "")
        : DEFAULTS.serverUrl,
      bearerToken: typeof parsed.bearerToken === "string" ? parsed.bearerToken.trim() : "",
      displayName: typeof parsed.displayName === "string" ? parsed.displayName.trim() : "",
    };
  } catch {
    // Corrupt entry: purge and fall back to defaults (YUMA_RULES §1.2).
    Spicetify.LocalStorage.remove(STORAGE_KEY);
    return { ...DEFAULTS };
  }
}

export function saveSettings(patch) {
  const next = { ...loadSettings(), ...patch };
  Spicetify.LocalStorage.set(STORAGE_KEY, JSON.stringify(next));
  return next;
}
