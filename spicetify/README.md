# yuma-together — Spicetify extension (ADR-017)

Music Together **guest** client for desktop Spotify: joins a session by code over
the online relay and plays along with the host (room-state apply loop against
Spotify's own player). Design docs: `docs/development/DESKTOP_LISTEN_ALONG_PLAN.md`
(T1) and `docs/architecture/DECISIONS.md` (ADR-017).

## Commands

| Command | Purpose |
| --- | --- |
| `npm install` | install pinned dev deps (esbuild, TECHSTACK §2c) |
| `npm test` | `node:test` suites — matcher/scorer/sync/planner/pathfinder/guest-control + wire conformance |
| `npm run build` | bundle `src/index.js` → `dist/yuma-together.js` |
| `npm run deploy` | build + copy into `%APPDATA%\spicetify\Extensions` |
| `npm run watch` | rebuild on change (dev loop: watch, then `spicetify apply`) |

## Enable in Spotify

```
spicetify config extensions yuma-together.js+
spicetify apply
```

`spicetify apply` hot-reloads extensions — no Spotify restart needed.

## First run

Profile menu → **Music Together…** → fill in:

- **Relay server URL** — pre-filled with the hosted relay.
- **Bearer token** — from `~\.yumaplayer\relay.properties` (`bearerToken`) or
  the Android build's `local.properties` (`TOGETHER_BEARER_TOKEN`). Never commit it.
- **Display name** + **session code** (from the hosting device) → *Join session*.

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

## Protocol conformance (ADR-017)

The relay protocol is re-implemented in JS; `:together` remains the
specification. Both directions are pinned to the JSON files in
`test/fixtures/`:

- `spicetify/test/protocol.test.js` — JS decodes every fixture, builders emit
  exactly the fixture field sets.
- `together` `SpicetifyWireFixtureTest` — Kotlin decodes every fixture and
  round-trips it with full structural equality (catches field renames/drops).

Change a wire message → update the fixtures and both suites in the same change.
