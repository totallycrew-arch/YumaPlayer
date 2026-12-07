import test from "node:test";
import assert from "node:assert/strict";
import { GuestControl } from "../src/guestcontrol.js";
import { PENDING_TIMEOUT_MS } from "../src/control.js";

const ROOM = {
  sessionId: "sess-01HXYZ",
  isPlaying: true,
  currentIndex: 0,
  queue: [
    { id: "trk-1", title: "One" },
    { id: "trk-2", title: "Two" },
  ],
  settings: { allowGuestsToControlPlayback: true },
};

/** Fake player adapter + clock + wire, so every GuestControl path runs without Spotify. */
function harness(options = {}) {
  const handlers = {};
  const adapter = {
    playing: false,
    uri: "spotify:track:A",
    progressMs: 0,
    durationMs: 100000,
    isPlaying: () => adapter.playing,
    getUri: () => adapter.uri,
    getProgress: () => adapter.progressMs,
    getDuration: () => adapter.durationMs,
    onEvent: (type, handler) => {
      handlers[type] = handler;
    },
    offEvent: (type, handler) => {
      if (handlers[type] === handler) delete handlers[type];
    },
  };
  const room = "room" in options ? options.room : structuredClone(ROOM);
  let clock = 1000;
  const sent = [];
  const notices = [];
  let blocked = 0;
  const control = new GuestControl({
    adapter,
    now: () => clock,
    send: (message) => {
      if (options.sendOk === false) return false;
      sent.push(message);
      return true;
    },
    notify: (kind, text) => notices.push({ kind, text }),
    getRoom: () => room,
    getParticipantId: () => ("participantId" in options ? options.participantId : "p-guest"),
    getMatchCache: () => options.cache ?? { "trk-2": "spotify:track:B" },
    onBlocked: () => {
      blocked += 1;
      control.clearPending();
    },
  });
  control.start();
  return {
    control,
    adapter,
    handlers,
    room,
    sent,
    notices,
    get blocked() {
      return blocked;
    },
    advance: (ms) => {
      clock += ms;
    },
    now: () => clock,
    /** Local user pressed play/pause: flip state, then the event lands. */
    firePlayPause(playing) {
      adapter.playing = playing;
      handlers.onplaypause();
    },
    /** A track change to [uri] reaches the songchange listener. */
    fireSongChange(uri) {
      adapter.uri = uri;
      handlers.songchange({ data: { item: { uri } } });
    },
    /** Progress while the current uri plays (drives auto-advance detection). */
    fireProgress(positionMs) {
      adapter.progressMs = positionMs;
      handlers.onprogress();
    },
  };
}

test("local pause sends control_request and arms the pending guard", () => {
  const h = harness();
  h.adapter.playing = true;
  h.firePlayPause(false);

  assert.deepEqual(h.sent, [
    {
      type: "control_request",
      sessionId: "sess-01HXYZ",
      participantId: "p-guest",
      action: { type: "pause" },
    },
  ]);
  assert.deepEqual(h.control.pending, {
    desiredIsPlaying: false,
    requestedAtMs: h.now(),
    expiresAtMs: h.now() + PENDING_TIMEOUT_MS,
  });

  // Broadcast still says playing → the guard blocks the revert…
  assert.equal(h.control.consumePending(h.room, h.now() + 100), false);
  // …until the host's own state reflects the pause.
  h.room.isPlaying = false;
  assert.equal(h.control.consumePending(h.room, h.now() + 200), true);
  assert.equal(h.control.pending, null);
});

test("our own remote applies are never echoed back as user intent", () => {
  const h = harness();
  h.adapter.playing = true;
  h.control.remote(
    () => {
      h.adapter.playing = false;
      h.firePlayPause(false); // the apply fires the event synchronously
    },
    { isPlaying: false },
  );
  h.firePlayPause(false); // and a late residual one after the depth drops
  assert.deepEqual(h.sent, [], "apply-induced events send nothing");

  // A disagreeing event inside the window is still user intent.
  h.firePlayPause(true);
  assert.equal(h.sent.length, 1, "user pressed play during the window");
  assert.deepEqual(h.sent[0].action, { type: "play" });
});

test("disabled host control notifies, reverts and sends nothing", () => {
  const h = harness();
  h.room.settings.allowGuestsToControlPlayback = false;
  h.firePlayPause(false);

  assert.deepEqual(h.sent, []);
  assert.equal(h.blocked, 1, "onBlocked reverts the local change");
  assert.deepEqual(h.notices, [{ kind: "error", text: "Guest control is disabled by the host" }]);

  // Same notice again inside the debounce window is dropped.
  h.advance(500);
  h.firePlayPause(true);
  assert.equal(h.notices.length, 1);
  assert.equal(h.blocked, 2, "the revert still runs every time");
  h.advance(1200);
  h.firePlayPause(false);
  assert.equal(h.notices.length, 2);
});

test("Spotify's own track advance is not sent as a skip", () => {
  const h = harness();
  h.fireProgress(99000); // 1s left of the 100s track
  h.fireSongChange("spotify:track:B"); // maps to trk-2 — the gate would allow it

  assert.deepEqual(h.sent, []);
  assert.deepEqual(h.notices, []);
  assert.equal(h.blocked, 0);
});

test("auto-advance detection runs before the settings gate", () => {
  const h = harness();
  h.room.settings.allowGuestsToControlPlayback = false;
  h.fireProgress(99000);
  h.fireSongChange("spotify:track:B");

  assert.deepEqual(h.sent, []);
  assert.deepEqual(h.notices, [], "a non-user event must not report a disabled gate");
  assert.equal(h.blocked, 0);
});

test("a user skip to a room track sends seek_to_track", () => {
  const h = harness();
  h.fireProgress(50000); // mid-track: a user action, not an advance
  h.fireSongChange("spotify:track:B");

  assert.deepEqual(h.sent[0].action, { type: "seek_to_track", trackId: "trk-2", positionMs: 0 });
  assert.equal(h.control.pending.desiredTrackId, "trk-2");

  // Guard clears only once the host's queue actually moved.
  assert.equal(h.control.consumePending(h.room, h.now() + 100), false);
  h.room.currentIndex = 1;
  assert.equal(h.control.consumePending(h.room, h.now() + 200), true);
  assert.equal(h.control.pending, null);
});

test("a skip outside the room queue reports instead of sending", () => {
  const h = harness();
  h.fireProgress(50000);
  h.fireSongChange("spotify:track:Z");

  assert.deepEqual(h.sent, []);
  assert.deepEqual(h.notices, [{ kind: "error", text: "Not a room track — skip not sent" }]);
});

test("a cache entry from another room is rejected", () => {
  const h = harness({ cache: { "trk-9": "spotify:track:C" } });
  h.fireProgress(50000);
  h.fireSongChange("spotify:track:C");

  assert.deepEqual(h.sent, []);
  assert.equal(h.notices.length, 1);
});

test("identical actions inside the dedupe window send once", () => {
  const h = harness();
  h.firePlayPause(false);
  h.advance(100);
  h.firePlayPause(false);
  assert.equal(h.sent.length, 1);

  h.advance(350);
  h.firePlayPause(false);
  assert.equal(h.sent.length, 2, "after the window a fresh gesture sends again");
});

test("a control that never left the socket arms no pending guard", () => {
  const h = harness({ sendOk: false });
  h.firePlayPause(false);

  assert.deepEqual(h.sent, []);
  assert.equal(h.control.pending, null, "nothing sent → applies must continue");
  assert.equal(h.control.consumePending(h.room, h.now() + 100), true);
});

test("no participant id (pre-welcome) and no room state send nothing", () => {
  const noWelcome = harness({ participantId: null });
  noWelcome.firePlayPause(false);
  assert.deepEqual(noWelcome.sent, []);

  const noRoom = harness({ room: null });
  noRoom.firePlayPause(false);
  assert.deepEqual(noRoom.sent, []);
});

test("stop detaches every listener and start reattaches them", () => {
  const h = harness();
  assert.deepEqual(Object.keys(h.handlers).sort(), ["onplaypause", "onprogress", "songchange"]);
  h.firePlayPause(false); // leave mid-flight with a guard armed
  assert.notEqual(h.control.pending, null);

  h.control.stop();
  assert.deepEqual(Object.keys(h.handlers), []);
  assert.equal(h.control.pending, null, "session state is forgotten");

  h.control.start();
  assert.deepEqual(Object.keys(h.handlers).sort(), ["onplaypause", "onprogress", "songchange"]);
});
