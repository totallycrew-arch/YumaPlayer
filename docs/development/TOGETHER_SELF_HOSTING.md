# Music Together — Online Sessions & Self-Hosting

This document describes how YumaPlayer's **online** Music Together sessions are
configured, and what a server must implement to host them.

> **Scope:** online (relay) sessions only. **LAN** sessions need no server — the
> host device runs `TogetherServer` itself and shares a `yuma://` join link on
> the local network.

---

## 1. Configuring the app

Open **Music Together** (toolbar overflow menu → *Music Together*), select
**Online** in the *Host* or *Join* card, then tap **Online server**.

| Field | Meaning | When blank |
| --- | --- | --- |
| **Server address** | Base HTTP(S) address of the relay, e.g. `https://together.example.com` | Falls back to the build's built-in default |
| **Access token** | Sent as `Authorization: Bearer <token>` on every REST call and WebSocket upgrade | Falls back to the token the build was compiled with (`TOGETHER_BEARER_TOKEN`) |

Both values are stored in DataStore preferences
(`together_online_server_url`, `together_online_token`) and apply to hosting **and**
joining.

Resolution order implemented in `TogetherOnlineEndpoint`:

1. User-configured server address (validated: `http://` or `https://` with a host;
   a pasted `ws://` / `wss://` value is normalized to `http://` / `https://`).
2. Endpoint discovery file fetched from GitHub (`EndpointSourceUrl`, cached for 6 h).
3. Cached value from the last successful discovery.

If all three yield nothing, the session fails with
*“Online server isn't configured yet — set it under ‘Online server’”*.

### Build-time defaults

| Source | Purpose |
| --- | --- |
| `local.properties` → `TOGETHER_BEARER_TOKEN` (or the environment variable of the same name) | Default bearer token baked into `BuildConfig.TOGETHER_BEARER_TOKEN` — see `app/build.gradle.kts` |
| CI secrets `TOGETHER_BEARER_TOKEN` | Same value for release builds (`.github/workflows/build.yml`, `release.yml`) |
| `EndpointSourceUrl` in `TogetherOnlineEndpoint.kt` | Discovery file containing the default server address (one URL per line, first non-blank line wins) |

The app never ships a server address or token in source: both come from
`local.properties` / CI secrets, per `YUMA_RULES.md` §6.

---

## 2. Server contract

A relay exposes two surfaces: a small **REST API** for creating/resolving
sessions, and a **WebSocket** room that relays playback state.

### 2.1 Base URL and derived WebSocket URL

The client appends `/v1` to the configured address if it does not already end
with it. Endpoints:

```
POST {base}/v1/together/sessions           # host creates a session
POST {base}/v1/together/sessions/resolve   # guest resolves a session code
WS   {base}/v1/together/ws                 # room WebSocket
```

If the server's `wsUrl` response field is unusable (localhost, `127.0.0.1`,
`0.0.0.0`, or an IPv4 base address paired with a hostname), the client derives
the WebSocket URL itself: `http` → `ws`, `https` → `wss`, default ports dropped,
`/v1` appended when missing, then `/together/ws`.

### 2.2 REST

Both endpoints require `Authorization: Bearer <token>` and
`Content-Type: application/json`.

**Create session** — `POST /v1/together/sessions`

```jsonc
// request
{ "hostDisplayName": "Koiverse", "settings": { "allowGuestsToAddTracks": true,
  "allowGuestsToControlPlayback": false, "requireHostApprovalToJoin": false } }

// 200 response
{ "sessionId": "…", "code": "ABCD12", "hostKey": "…", "guestKey": "…",
  "wsUrl": "wss://together.example.com/v1/together/ws", "settings": { … } }
```

`code` is the short string the guest types in. `hostKey` / `guestKey` are the
`sessionKey` values each side presents in its `client_hello`.

**Resolve code** — `POST /v1/together/sessions/resolve`

```jsonc
// request
{ "code": "ABCD12" }

// 200 response
{ "sessionId": "…", "guestKey": "…", "wsUrl": "…", "settings": { … } }
```

**Errors** — non-2xx responses may carry `{ "ok": false, "error": "…", "code": "…" }`.
The client maps `404` → *Session not found*, `5xx` → *Server error*, `429` →
*Too many requests*; other statuses fall back to the `error` message or a
generic text. Timeouts are 15 s with one retry for connection/IO failures.

### 2.3 WebSocket protocol

JSON frames, `classDiscriminator` is **`type`**, `protocolVersion` is **2**
(`TogetherProtocolVersion`). Unknown fields are ignored, so additive changes are
safe.

**Version gate:** the server must reject a `client_hello` whose
`protocolVersion` is not exactly `2` with a `server_error` carrying
`code: "PROTOCOL_MISMATCH"` and
`message: "Unsupported protocol version 2 (client sent <X>); update the client."`,
then close the socket. All clients must be updated together.

**Client → server**

| `type` | Payload | Notes |
| --- | --- | --- |
| `client_hello` | `protocolVersion: 2`, `sessionId`, `sessionKey`, `clientId`, `displayName` | First frame after connecting; `sessionKey` is `hostKey` (host) or `guestKey` (guest). `clientId` is stable per client so reconnects keep the same `participantId` |
| `join_decision` | `sessionId`, `participantId`, `approved` | Host approves/rejects a pending guest |
| `control_request` | `sessionId`, `participantId`, `action` | Guest → host transport for playback control |
| `add_track_request` | `sessionId`, `participantId`, `track`, `mode` | `mode`: `PLAY_NEXT` \| `ADD_TO_QUEUE` |
| `host_transfer` | `sessionId`, `participantId` | Hand over host role |
| `kick` / `ban` | `sessionId`, `participantId`, `reason?` | Moderation |
| `room_state` | `state` | Host broadcasts the authoritative room state (see cadence below) |
| `heartbeat_ping` | `sessionId`, `pingId`, `clientElapsedRealtimeMs` | Clock skew measurement (host pings every 2 s) |
| `client_leave` | `sessionId`, `participantId` | Explicit leave: processed immediately (no reconnect grace) |

**Server → client**

| `type` | Payload |
| --- | --- |
| `server_welcome` | `protocolVersion: 2`, `sessionId`, `participantId`, `role` (`HOST`\|`GUEST`), `isPending`, `settings` |
| `join_request` | `sessionId`, `participant` — sent to the host when someone asks to join |
| `participant_joined` / `participant_left` | `sessionId`, `participant` / `participantId`, `reason?` |
| `room_state` | `state` — relayed to every participant (latest-wins per guest, see semantics) |
| `host_offline` | `sessionId`, `graceMs` — host socket dropped; guests keep playing on their own timeline during the grace window |
| `host_online` | `sessionId` — host reconnected inside the grace window |
| `host_transferred` | `sessionId`, `participantId` |
| `control_request` / `add_track_request` | as above, relayed to the host |
| `heartbeat_pong` | `sessionId`, `pingId`, `clientElapsedRealtimeMs`, `serverElapsedRealtimeMs` |
| `server_error` | `sessionId?`, `message`, `code?` |

`heartbeat_pong.serverElapsedRealtimeMs` is the server's monotonic clock in
milliseconds (the reference relay uses `Math.floor(process.uptime() * 1000)`),
so delays are monotonic and never affected by wall-clock changes. Clients keep
the lowest-RTT sample (anchor for `sentAtServerMs` age) and smooth RTT for
diagnostics; before the first pong settles, the guest falls back to a 350 ms
delivery estimate.

Room state payload (`TogetherRoomState`, protocol v2):

```jsonc
{ "sessionId": "…", "hostId": "…",
  "participants": [ { "id": "…", "name": "…", "isHost": false,
                      "isPending": false, "isConnected": true } ],
  "settings": { "allowGuestsToAddTracks": true, "allowGuestsToControlPlayback": false,
                "requireHostApprovalToJoin": false },
  "queue": [ { "id": "…", "title": "…", "artists": ["…"],
               "durationSec": 213, "thumbnailUrl": null, "instanceId": "…" } ],
  "queueHash": "…", "currentIndex": 0, "windowStartIndex": 0,
  "isPlaying": true, "positionMs": 42117, "repeatMode": 0,
  "shuffleEnabled": false, "sentAtElapsedRealtimeMs": 123456789,
  "revision": 7, "sentAtServerMs": 987654321 }
```

Protocol v2 fields:

- `revision` — host intent revision. Bumps only on real discontinuities: the
  first sample, track/queue change, play/pause, repeat/shuffle, or a seek more
  than 1.5 s away from extrapolated progress. Ordinary progress heartbeats keep
  the same revision.
- `sentAtServerMs` — relay-server clock estimate when the host sampled the
  state (`0` on LAN and before the first online heartbeat settles across).
- `windowStartIndex` — absolute queue index of `queue[0]`; `currentIndex` is
  relative to the bounded queue slice.
- `TogetherTrack.instanceId` — stable identity of a queue entry, independent of
  its position in the sliding window (Spotify queue `uid`, or a synthetic
  per-entry id on Android). Legacy `id` comparison remains the fallback.

**Queue window:** the host sends only a bounded slice — up to 15 tracks behind
the current one, the current track and up to 15 upcoming tracks
(`TogetherPlaybackSync.QueueWindowBehind/Ahead`) — never the full playlist.
Upcoming entries follow the effective playback order (Spotify's current
shuffled order when shuffle is on); guests never recompute shuffle.

**Host cadence:** the host polls the local player every
`HostPollIntervalMs` (200 ms). It broadcasts immediately when the revision or
the room settings/participants signature changes, and sends a progress-only
heartbeat every `IdleBroadcastIntervalMs` (2000 ms) while idle.

**Guest application:** the client keeps only the latest room state
(conflated, latest-wins). States older than the last applied one (lower
revision, or same revision with an older `sentAtServerMs`) are dropped.
Revision changes are hard sync points (seek/play/pause as needed). Progress
heartbeats never hard-seek in the normal case: drift up to 150 ms is ignored,
150–300 ms resets any speed nudge to 1.0x, 300–3000 ms gently nudges playback
speed by at most ±3% (`MaxSpeedNudge`; Spicetify falls back to seek-only
because Spotify exposes no playback-rate control), and drift ≥ 3000 ms triggers
a single hard seek. No correction happens while paused or buffering. During a
host outage guests freewheel on their own timeline and re-sync when the host
returns.

`track.id` carries the host's local media id, and the two host platforms use
different forms:

- the Spicetify host sends the **bare Spotify id** (the `spotify:track:` uri
  prefix is sliced off, e.g. `4uLU6hMCjMI75M1A2tKUQC`);
- an Android host sends its **placeholder form** `spotify:<id>` (or a raw
  YouTube id for a non-Spotify track);
- `spotify:track:<id>` is also accepted, because guests echo local uris.

Track identity is therefore compared **canonically** — `:together`'s
`TogetherTrackIds` and the extension's `canonicalTrackId` strip the prefixes
before matching room-queue entries, guest control ids and pending guards. An
Android guest maps Spotify wire ids onto its local `spotify:<id>` placeholder
and registers the incoming metadata, so `SpotifyPlaceholders` resolves the
track to a YouTube stream even when it is not in the phone's library; YouTube
ids pass through and play natively.

#### Relay semantics

The server is mostly a **dumb relay with a participant registry**, with a
150 s reconnect grace (`TOGETHER_SESSION_GRACE_MS`):

1. On `client_hello`, validate `protocolVersion === 2` (otherwise
   `PROTOCOL_MISMATCH`) and `sessionKey`, assign a `participantId`, reply with
   `server_welcome`, then broadcast `participant_joined` (or `join_request`
   when `requireHostApprovalToJoin` is set and the guest is pending). A
   reconnecting participant (same `clientId`) keeps its id and does not
   re-broadcast `participant_joined` or re-ask approval.
2. Forward `room_state` from the host to every connected non-pending guest.
   Guests never author it. Forwarding is **coalesced latest-wins** per guest:
   while a guest socket is backed up (queued bytes above 64 KB) only the
   newest frame is kept, so a slow guest receives one fresh snapshot instead
   of a stale backlog.
3. Forward `control_request`, `add_track_request`, `host_transfer`, `kick`, `ban`
   from guests to the host; forward `join_decision` from the host to the target
   guest and to the room.
4. **Host disconnect:** the session and participants are kept for the grace
   window (`TOGETHER_SESSION_GRACE_MS`, default `150000`). Guests receive
   `host_offline` with `graceMs` and keep playing. If the host reconnects with
   the same `clientId` inside the grace window, the timer is cleared and guests
   receive `host_online`; an older live host socket is retired silently. If the
   grace expires, the server ends the session and guests receive `server_error`
   with `code: "HOST_ENDED"`.
5. **Guest disconnect:** kept for the same grace window so reconnect is
   seamless; only after expiry is `participant_left` (`reason: "Disconnected"`)
   broadcast and the participant dropped.
6. **Explicit leave:** `client_leave` is immediate — a guest is removed and
   `participant_left` (`reason: "Left"`) is broadcast right away; a host leaving
   ends the session for every guest with `HOST_ENDED`.
7. `heartbeat_pong` returns the server's monotonic elapsed milliseconds so hosts
   and guests can estimate the relay clock with min-RTT sampling.
8. Enforce the bearer token on the HTTP and WS surfaces, and rate-limit session
   creation.

Soft `server_error` codes (`GUEST_CONTROL_DISABLED`, `GUEST_ADD_DISABLED`,
`HOST_OFFLINE`) are non-terminal: clients show a notice and keep the session.
Terminal codes (`PROTOCOL_MISMATCH`, `NOT_FOUND`, `INVALID_KEY`,
`JOIN_REJECTED`, `KICKED`, `BANNED`, `HOST_ENDED`) end the session; in
particular `PROTOCOL_MISMATCH` tells the user to update the client.

The client sends WebSocket pings every 25 s — keep read timeouts above that.
The host heartbeat ping used for clock sync runs every 2 s.

### 2.4 TLS

Use `https://` / `wss://` for anything beyond a private LAN. Terminate TLS on a
reverse proxy (Caddy, nginx, Cloudflare) and forward the WebSocket with upgrade
headers preserved; mixed content is blocked in the app's WebView-free stack but
`ws://` to a public host will be intercepted by Android's cleartext policy
unless explicitly permitted.

### 2.5 Reference implementation

A ready-to-run relay lives in [`server/`](../../server/) (Node 18+, Express +
`ws`, no database). It implements everything in this section, including
`?token=` WebSocket auth for browsers (the Spicetify extension cannot set
headers). Setup, environment variables, reverse-proxy config and limitations:
[`server/README.md`](../../server/README.md). The same kit ships with the
[`listen-together`](https://github.com/totallycrew-arch/listen-together)
extension repo and its release assets.

---

## 3. Troubleshooting

| Symptom | Cause |
| --- | --- |
| *Online server isn't configured yet* | No user address, no discovery file reachable, and no cached value — set the address in **Online server** |
| *No access token — add one under "Online server"* | Blank user token and a build compiled without `TOGETHER_BEARER_TOKEN` |
| *Connection failed: Server not found* | Typo in the address, or DNS failure |
| *Connection failed: Connection refused* | Service not listening, or wrong port |
| *Secure connection failed* | TLS certificate invalid / `ws://` used where `wss://` is required |
| *Session not found* (404) | Guest typed a code for an expired session, or guest and host point at different servers |
| *Server error (5xx)* | Relay is down — check its logs |
| Joins then instantly *Disconnected* | Server closed the socket: rejected `sessionKey`, `PROTOCOL_MISMATCH` (old client vs v2 relay), or an idle timeout under 25 s |
| *Host connection lost — continuing playback…* | Host socket dropped; session survives for up to 150 s (`TOGETHER_SESSION_GRACE_MS`) while guests freewheel |
| Session ends after ~2.5 min of a dropped host | Host offline grace expired; the relay ended the room with `HOST_ENDED` |

---

## 4. Related code

| Area | File |
| --- | --- |
| Endpoint resolution, URL/token helpers | `together/src/main/kotlin/moe/rukamori/archivetune/together/TogetherOnlineEndpoint.kt` |
| REST client | `together/src/main/kotlin/moe/rukamori/archivetune/together/TogetherOnlineApi.kt` |
| Host WebSocket client | `together/src/main/kotlin/moe/rukamori/archivetune/together/TogetherOnlineHost.kt` |
| Guest WebSocket client | `together/src/main/kotlin/moe/rukamori/archivetune/together/TogetherClient.kt` |
| Wire protocol | `together/src/main/kotlin/moe/rukamori/archivetune/together/TogetherMessages.kt` |
| Sync rules / queue window / revisions | `together/src/main/kotlin/moe/rukamori/archivetune/together/TogetherPlaybackSync.kt`, `TogetherQueueWindow.kt`, `TogetherHostRevision.kt` |
| Service entry points | `app/src/main/kotlin/re/muwmix/yuma/playback/together/MusicServiceTogether.kt` |
| Reference relay | `server/server.js` (tests: `server/test/relay.test.js`) |
| Spicetify extension | `spicetify/src/` (tests: `spicetify/test/`) |
| Settings UI | `app/src/main/kotlin/re/muwmix/yuma/ui/screens/settings/together/MusicTogetherScreen.kt`, `MusicTogetherOnlineServerDialog.kt` |
