/*
 * YumaPlayer (2026) | GPL-3.0 License | Contributors: see git history
 *
 * Music Together Spicetify extension entry point (ADR-017): waits for the
 * Spicetify API, wires settings + menu UI, and hands off to GuestSession
 * (join) or HostSession (host) — one role at a time.
 */
import { GuestSession } from "./guest.js";
import { HostSession } from "./host.js";
import { renderHostPanel } from "./hostui.js";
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
    /** @type {HostSession|null} */
    let host = null;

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
        if (host) {
          host.end();
          host = null;
          notify("info", "Hosting session ended");
        }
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
      startHost: async (options) => {
        if (session) session.leave(); // one role at a time
        if (host) host.end();
        host = new HostSession(settings, notify);
        await host.create(options);
      },
      endHost: () => {
        if (!host) return;
        const wasActive = host.active;
        host.end();
        host = null;
        if (wasActive) notify("info", "Hosting session ended");
      },
      isHosting: () => host?.active === true,
      getHostState: () => host?.state() ?? null,
      renderHostPanel: () => renderHostPanel(actions),
      setRoomSettings: (patch) => host?.updateSettings(patch),
      approveJoin: (participantId, approved) => host?.approve(participantId, approved),
      kickParticipant: (participantId) => host?.kick(participantId),
      getStatus: () =>
        session?.joined ? "Connected" : host?.active ? `Hosting ${host.code}` : "Not connected",
    };

    registerUi(actions);
    console.log("[yuma-together] extension loaded");
  } catch (error) {
    // Never die silently (YUMA_RULES §1.2): surface the boot failure.
    console.error("[yuma-together] boot failed", error);
    window.Spicetify?.showNotification?.(`yuma-together failed: ${error.message}`, true, 10000);
  }
})();
