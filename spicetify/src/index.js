/*
 * YumaPlayer (2026) | GPL-3.0 License | Contributors: see git history
 *
 * Music Together Spicetify extension entry point (ADR-017): waits for the
 * Spicetify API, wires settings + menu UI, and hands off to GuestSession.
 */
import { GuestSession } from "./guest.js";
import { loadSettings, saveSettings } from "./settings.js";
import { notify, registerUi } from "./ui.js";

const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

(async () => {
  try {
    for (let i = 0; i < 100 && (!window.Spicetify || !Spicetify.showNotification); i++) {
      await wait(200);
    }
    if (!window.Spicetify) {
      console.error("[yuma-together] Spicetify API never appeared — extension idle");
      return;
    }

    let settings = loadSettings();
    /** @type {GuestSession|null} */
    let session = null;

    const actions = {
      getSettings: () => settings,
      saveSettings: (patch) => {
        const previous = settings;
        settings = saveSettings(patch);
        const credentialsChanged =
          previous.serverUrl !== settings.serverUrl || previous.bearerToken !== settings.bearerToken;
        if (session && credentialsChanged) {
          session.leave("Credentials changed — join again");
          session = null;
        }
      },
      join: async (code) => {
        if (session) session.leave();
        // Fresh session per join so it always reads the latest settings.
        session = new GuestSession(settings, notify);
        await session.join(code);
      },
      leave: () => {
        if (session) {
          session.leave();
          session = null;
          notify("info", "Left session");
        }
      },
      getStatus: () => (session?.joined ? "Connected" : "Not connected"),
    };

    registerUi(actions);
    console.log("[yuma-together] extension loaded");
  } catch (error) {
    // Never die silently (YUMA_RULES §1.2): surface the boot failure.
    console.error("[yuma-together] boot failed", error);
    window.Spicetify?.showNotification?.(`yuma-together failed: ${error.message}`, true, 10000);
  }
})();
