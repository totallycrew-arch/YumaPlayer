# yuma-together — Spicetify extension (ADR-017)

Music Together client for desktop Spotify, both roles: **guest** (join a
session by code and play along with the host) and **host** (create a session
that others follow, with Spotify's own queue as the room queue). The extension
speaks the relay protocol directly from inside Spotify. Design docs:
`docs/development/DESKTOP_LISTEN_ALONG_PLAN.md` (T1/T2) and
`docs/architecture/DECISIONS.md` (ADR-017).

> **Standalone repo:** this extension is also published at
> [`totallycrew-arch/listen-together`](https://github.com/totallycrew-arch/listen-together)
> with downloadable releases and the relay kit. The source here stays the
> canonical copy (the Kotlin wire-conformance test reads `test/fixtures/`); the
> two trees are kept in sync.

## Install from a release

1. Download `yuma-together.js` from
   [Releases](https://github.com/totallycrew-arch/listen-together/releases).
2. Copy it into your Spicetify extensions directory:
   - Windows: `%APPDATA%\spicetify\Extensions\`
   - Linux/macOS: `~/.config/spicetify/Extensions/`
3. Enable and apply:

   ```
   spicetify config extensions yuma-together.js+
   spicetify apply
   ```

`spicetify apply` hot-reloads extensions — no Spotify restart needed.

Building from source and other commands:

| Command | Purpose |
| --- | --- |
| `npm install` | install pinned dev deps (esbuild, TECHSTACK §2c) |
| `npm test` | `node:test` suites — matcher/scorer/sync/planner/pathfinder/guest-control/host-state + wire conformance |
| `npm run build` | bundle `src/index.js` → `dist/yuma-together.js` |
| `npm run deploy` | build + copy into `%APPDATA%\spicetify\Extensions` |
| `npm run watch` | rebuild on change (dev loop: watch, then `spicetify apply`) |

## First run

You need a relay server — either one you host yourself (see
[Self-hosting the relay](#self-hosting-the-relay)) or a relay URL + token
someone shared with you.

Profile menu → **Music Together…** → fill in:

- **Relay server URL** — your relay, e.g. `https://together.example.com`.
  There is **no default**; the extension ships without pointing at anyone's
  server. The value is saved locally and reused.
- **Bearer token** — the relay's `TOGETHER_BEARER_TOKEN` (from
  `~\.yumaplayer\relay.properties` (`bearerToken`) or the Android build's
  `local.properties` (`TOGETHER_BEARER_TOKEN`)). Never commit it.
- **Display name** + **session code** (from the hosting device) → *Join session*.

## Self-hosting the relay

The relay is one Node.js process (~300 lines) with no database. Recipe:

```bash
cd server
npm ci
TOGETHER_BEARER_TOKEN="$(openssl rand -hex 32)" node server.js   # listens on :8080
```

Put it behind HTTPS so browsers allow `wss://` (nginx/Caddy/Render/Fly all
work), then enter the public URL and the same token in the extension settings.
Full guide, environment variables, reverse-proxy config, Docker notes and
limitations: [`server/README.md`](https://github.com/totallycrew-arch/listen-together/blob/main/server/README.md).

## Guest control

While joined, local transport actions are forwarded to the host as
`control_request` messages — play/pause and skip only, mirroring the Android
guest (`requestTogetherControl`; in-track seeks are deliberately not sent,
matching Android, where local seeks get reverted by the apply loop anyway):

- **Gate** — requires the host's `allowGuestsToControlPlayback` setting; when
  off, a toast explains and playback keeps following the room.
- **Echo suppression** — our own `pause()`/`play()`/track switches fire the
  same player events as user clicks, so applies made on behalf of the room are
  marked and their events dropped (350 ms send dedupe, 700 ms echo window).
- **Pending guard** — after a send, room states that don't yet reflect the
  control are skipped for up to 5 s so the apply loop can't fight the user.
- **Skip mapping** — a `songchange` is forwarded only when the new track
  resolves to an id in the current room queue; Spotify auto-advancing to the
  next track is detected (previous track ended within 1.5 s) and not echoed.

Logic lives in `src/control.js` (pure, Android-mirrored constants) and
`src/guestcontrol.js` (event wiring); covered by `test/control.test.js` and
`test/guestcontrol.test.js`. Console markers: `[yuma-together] control
<type> -> sent` and `[yuma-together] auto-advance — no skip sent`.

## Hosting

Profile menu → **Music Together…** → set the **Host settings** (*guests can
control playback*, *guests can add tracks*, *require approval before guests
join*) → *Host session*. Approval is fixed at creation time, because the relay
decides pending at hello; the other two remain changeable from the panel. The
modal re-opens onto the hosting panel:

- **Session code** + *Copy* — what guests join with.
- **Live toggles** — *guests can control playback* and *guests can add tracks*
  travel with every broadcast, so they take effect on the next one.
- **Roster** — connected guests, with *Approve*/*Decline* for pending joins and
  *Kick* for connected ones; refreshes while the panel is open.
- **End session** — closes the room; guests get "Host ended the session".

Behaviour:

- **Broadcast** — Spotify's queue *is* the room queue (`prev + current + next`
  → `queue` with `currentIndex` after the history), sent every 500 ms.
  `queueHash` stays blank: Android's `needsQueueRebuild` falls back to id-list
  comparison when it is blank, so no md5 is ported.
- **Guest requests** — `control_request`/`add_track_request` are gated by the
  room settings, then mapped against the live queue and applied to the local
  player. Track ids are compared canonically (`canonicalTrackId`), so an
  Android guest's `spotify:<id>`/`spotify:track:<id>` echo still lands on the
  bare room id; a `spotify:<id>` add maps straight to its Spotify uri. Adds use
  an anchored `insertIntoQueue`: PLAY_NEXT goes before the first up-next track,
  ADD_TO_QUEUE after the last.
- **Repeat** — Spotify's `0/1/2` (off/all/one) and media3's `0/1/2`
  (off/one/all) disagree about 1 and 2, so the wire value is swapped both ways.
- **Roles are exclusive** — hosting ends a guest session (with a toast) and
  joining ends a host session.
- **Terminal errors** — `server_error` (kicked, declined, host gone) closes the
  session instead of rejoining; the relay drops a kicked guest from the roster
  but leaves the socket to the client, which is why the close is client-side.

Logic lives in `src/hoststate.js` (pure) and `src/host.js` (event wiring), the
panel in `src/hostui.js`; covered by `test/hoststate.test.js` and
`test/client.test.js`. Console markers: `[yuma-together] host: control <type>
from <pid> -> <op>`, `host: <type> blocked (control disabled)`, `host: add
blocked (adding disabled)`, `host: added <id> (play next|queue) from <pid>`.

> **Note** — Chromium throttles timers on a hidden page, so hosting with the
> Spotify window minimised or fully covered slows the 500 ms broadcast (down to
> ~1/min after a few minutes). Inbound guest requests are socket-driven and
> still apply immediately; only the outgoing state cadence is affected.

## Protocol conformance (ADR-017)

The relay protocol is re-implemented in JS; `:together` remains the
specification. Both directions are pinned to the JSON files in
`test/fixtures/`:

- `spicetify/test/protocol.test.js` — JS decodes every fixture, builders emit
  exactly the fixture field sets.
- `together` `SpicetifyWireFixtureTest` — Kotlin decodes every fixture and
  round-trips it with full structural equality (catches field renames/drops).

Change a wire message → update the fixtures and both suites in the same change.
