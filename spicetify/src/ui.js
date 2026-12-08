/*
 * YumaPlayer (2026) | GPL-3.0 License | Contributors: see git history
 *
 * Settings/join UI: a Spicetify profile-menu entry opening a PopupModal form
 * (server URL, bearer token, display name, session code) plus the shared
 * notification channel for session events.
 */

/** Toast channel used by the whole extension. */
export function notify(kind, text) {
  Spicetify.showNotification(text, kind === "error", 5000);
}

/**
 * @param {object} actions
 * @param {() => {serverUrl: string, bearerToken: string, displayName: string}} actions.getSettings
 * @param {(patch: object) => void} actions.saveSettings
 * @param {(code: string) => Promise<void>} actions.join
 * @param {() => void} actions.leave
 * @param {() => string} actions.getStatus
 */
export function registerUi(actions) {
  // spicetify 2.46.7: Spicetify.Menu exposes {Item, SubMenu} only — items
  // register on the instance (ContextMenuV2.Item.register()).
  const item = new Spicetify.Menu.Item("Music Together…", true, () => openModal(actions));
  item.register();
}

function openModal(actions) {
  const settings = actions.getSettings();

  if (actions.isHosting()) {
    Spicetify.PopupModal.display({ title: "Music Together — Hosting", content: actions.renderHostPanel() });
    return;
  }

  const wrap = document.createElement("div");
  wrap.style.cssText = "display:flex;flex-direction:column;gap:12px;font-size:14px;";

  const server = textInput("Relay server URL", settings.serverUrl, "text");
  const token = textInput("Bearer token", settings.bearerToken, "password");
  const name = textInput("Display name", settings.displayName, "text");
  const code = textInput("Session code (e.g. AB12CD)", "", "text");
  // Room settings are chosen before the session exists; the panel can still
  // change the two live ones afterwards, and approval is fixed at creation.
  const control = checkbox("Guests can control playback", false);
  const addTracks = checkbox("Guests can add tracks", true);
  const approval = checkbox("Require approval before guests join", false);

  const hostSettings = document.createElement("div");
  hostSettings.style.cssText = "display:flex;flex-direction:column;gap:8px;";
  const hostSettingsCaption = document.createElement("span");
  hostSettingsCaption.style.cssText = "opacity:.7;font-size:12px;";
  hostSettingsCaption.textContent = "Host settings";
  hostSettings.append(hostSettingsCaption, control.element, addTracks.element, approval.element);

  const status = document.createElement("div");
  status.style.cssText = "opacity:.75;";
  status.textContent = `Status: ${actions.getStatus()}`;

  const buttons = document.createElement("div");
  buttons.style.cssText = "display:flex;gap:8px;";

  const joinBtn = button("Join session", true, async () => {
    if (!code.value.trim()) {
      notify("error", "Enter a session code first");
      return;
    }
    actions.saveSettings({
      serverUrl: server.value,
      bearerToken: token.value,
      displayName: name.value,
    });
    Spicetify.PopupModal.hide();
    try {
      await actions.join(code.value.trim());
    } catch (error) {
      notify("error", `Join failed: ${error.message}`);
    }
  });

  const leaveBtn = button("Leave", false, () => {
    actions.leave();
    Spicetify.PopupModal.hide();
  });

  const hostBtn = button("Host session", false, async () => {
    actions.saveSettings({
      serverUrl: server.value,
      bearerToken: token.value,
      displayName: name.value,
    });
    Spicetify.PopupModal.hide();
    try {
      await actions.startHost({
        allowGuestsToControlPlayback: control.input.checked,
        allowGuestsToAddTracks: addTracks.input.checked,
        requireHostApprovalToJoin: approval.input.checked,
      });
      // Straight onto the hosting panel — the session code and roster are the
      // point of the flow, and a 5s toast is not a place to read a code.
      openModal(actions);
    } catch (error) {
      notify("error", `Host failed: ${error.message}`);
    }
  });

  buttons.append(joinBtn, leaveBtn, hostBtn);
  wrap.append(
    labeled("Relay server URL", server),
    labeled("Bearer token", token),
    labeled("Display name", name),
    labeled("Session code", code),
    hostSettings,
    buttons,
    status,
  );

  Spicetify.PopupModal.display({ title: "Music Together", content: wrap });
}

function labeled(text, input) {
  const label = document.createElement("label");
  label.style.cssText = "display:flex;flex-direction:column;gap:4px;";
  const caption = document.createElement("span");
  caption.style.cssText = "opacity:.7;font-size:12px;";
  caption.textContent = text;
  label.append(caption, input);
  return label;
}

function textInput(placeholder, value, type) {
  const input = document.createElement("input");
  input.type = type;
  input.placeholder = placeholder;
  input.value = value;
  input.style.cssText =
    "background:var(--background-highlight,#282828);color:var(--text-base,#fff);" +
    "border:1px solid rgba(255,255,255,.2);border-radius:4px;padding:8px;font-size:14px;";
  return input;
}

/** Standalone checkbox row (host option / room-setting toggles). */
function checkbox(label, checked) {
  const box = document.createElement("input");
  box.type = "checkbox";
  box.checked = checked;
  box.style.cssText = "accent-color:var(--spice-button,#1db954);width:16px;height:16px;cursor:pointer;";
  const row = document.createElement("label");
  row.style.cssText = "display:flex;align-items:center;gap:8px;cursor:pointer;font-size:14px;";
  const text = document.createElement("span");
  text.textContent = label;
  row.append(box, text);
  return { element: row, input: box };
}

/** Exported for hostui.js (one-directional import: hostui → ui). */
export function button(text, primary, onClick) {
  const el = document.createElement("button");
  el.textContent = text;
  el.style.cssText =
    "cursor:pointer;border:none;border-radius:999px;padding:8px 16px;font-size:14px;font-weight:700;" +
    (primary
      ? "background:var(--spice-button,#1db954);color:#000;"
      : "background:rgba(255,255,255,.1);color:var(--text-base,#fff);");
  el.addEventListener("click", onClick);
  return el;
}
