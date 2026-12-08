/*
 * YumaPlayer (2026) | GPL-3.0 License | Contributors: see git history
 *
 * Host panel inside the Music Together modal: session code with copy, the
 * live room-setting toggles, the participant roster with approve/decline
 * and kick actions, and End session. The roster re-renders on a timer while
 * the panel is attached to the document, so joins and approvals appear
 * without reopening the modal. Rendered through actions.renderHostPanel
 * (index.js) to keep the ui.js → hostui dependency one-directional.
 */
import { button, notify } from "./ui.js";

const PANEL_STYLE = "display:flex;flex-direction:column;gap:12px;font-size:14px;";

function row(gap = 8) {
  const el = document.createElement("div");
  el.style.cssText = `display:flex;align-items:center;gap:${gap}px;`;
  return el;
}

function caption(text) {
  const el = document.createElement("span");
  el.style.cssText = "opacity:.7;font-size:12px;";
  el.textContent = text;
  return el;
}

/**
 * @param {object} actions modal actions from index.js (getHostState,
 *   setRoomSettings, approveJoin, kickParticipant, endHost)
 * @returns {HTMLElement} modal content element
 */
export function renderHostPanel(actions) {
  const state = actions.getHostState() ?? { code: "", settings: {}, participants: [] };
  const wrap = document.createElement("div");
  wrap.style.cssText = PANEL_STYLE;

  // Session code — the thing the host reads out loud.
  const codeRow = row();
  const code = document.createElement("strong");
  code.style.cssText = "font-size:24px;letter-spacing:3px;";
  code.textContent = state.code;
  codeRow.append(
    code,
    button("Copy", false, async () => {
      try {
        await navigator.clipboard.writeText(state.code);
        notify("info", "Session code copied");
      } catch {
        notify("error", "Copy failed — read the code manually");
      }
    }),
  );

  // Room settings: the two runtime toggles travel with every broadcast.
  const toggles = document.createElement("div");
  toggles.style.cssText = "display:flex;flex-direction:column;gap:6px;";
  toggles.append(
    toggleRow("Guests can control playback", state.settings.allowGuestsToControlPlayback === true, (checked) =>
      actions.setRoomSettings({ allowGuestsToControlPlayback: checked }),
    ),
    toggleRow("Guests can add tracks", state.settings.allowGuestsToAddTracks === true, (checked) =>
      actions.setRoomSettings({ allowGuestsToAddTracks: checked }),
    ),
    caption(
      state.settings.requireHostApprovalToJoin === true
        ? "Join approval: on — new guests wait for your OK"
        : "Join approval: off — guests join immediately",
    ),
  );

  // Participant roster — rebuilt on every refresh tick.
  const roster = document.createElement("div");
  roster.style.cssText = "display:flex;flex-direction:column;gap:6px;";
  const renderRoster = () => {
    const participants = actions.getHostState()?.participants ?? [];
    const connected = participants.filter((p) => !p.isPending).length;
    const pending = participants.length - connected;
    const head = caption(
      pending > 0 ? `Participants: ${connected} connected, ${pending} waiting` : `Participants: ${connected}`,
    );
    const list = document.createElement("div");
    list.style.cssText = "display:flex;flex-direction:column;gap:6px;";
    for (const participant of participants) {
      const item = row();
      const name = document.createElement("span");
      const tag = participant.isHost ? " (you)" : participant.isPending ? " — waiting" : "";
      name.textContent = `${participant.name}${tag}`;
      item.append(name);
      if (participant.isPending) {
        item.append(
          button("Approve", true, () => actions.approveJoin(participant.id, true)),
          button("Decline", false, () => actions.approveJoin(participant.id, false)),
        );
      } else if (!participant.isHost) {
        item.append(button("Kick", false, () => actions.kickParticipant(participant.id)));
      }
      list.append(item);
    }
    roster.replaceChildren(head, list);
  };
  renderRoster();

  const endBtn = button("End session", false, () => {
    actions.endHost();
    Spicetify.PopupModal.hide();
  });

  wrap.append(codeRow, caption("Share this code — guests join it from Music Together"), toggles, roster, endBtn);

  // Live refresh while visible; stop as soon as the modal closes (detached).
  const timer = setInterval(() => {
    if (!document.contains(wrap)) {
      clearInterval(timer);
      return;
    }
    renderRoster();
  }, 1500);

  return wrap;
}

function toggleRow(label, checked, onChange) {
  const el = row();
  const box = document.createElement("input");
  box.type = "checkbox";
  box.checked = checked;
  box.style.cssText = "accent-color:var(--spice-button,#1db954);width:16px;height:16px;cursor:pointer;";
  box.addEventListener("change", () => onChange(box.checked));
  const text = document.createElement("span");
  text.textContent = label;
  el.append(box, text);
  return el;
}
