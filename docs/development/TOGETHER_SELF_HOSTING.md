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

JSON frames, `classDiscriminator` is **`type`**, `protocolVersion` is **1**
(`TogetherProtocolVersion`). Unknown fields are ignored, so additive changes are
safe.

**Client → server**

| `type` | Payload | Notes |
| --- | --- | --- |
| `client_hello` | `protocolVersion`, `sessionId`, `sessionKey`, `clientId`, `displayName` | First frame after connecting; `sessionKey` is `hostKey` (host) or `guestKey` (guest) |
| `join_decision` | `sessionId`, `participantId`, `approved` | Host approves/rejects a pending guest |
| `control_request` | `sessionId`, `participantId`, `action` | Guest → host transport for playback control |
| `add_track_request` | `sessionId`, `participantId`, `track`, `mode` | `mode`: `PLAY_NEXT` \| `ADD_TO_QUEUE` |
| `host_transfer` | `sessionId`, `participantId` | Hand over host role |
| `kick` / `ban` | `sessionId`, `participantId`, `reason?` | Moderation |
| `room_state` | `state` | Host broadcasts the authoritative room state (~every `BroadcastIntervalMs`) |
| `heartbeat_ping` | `sessionId`, `pingId`, `clientElapsedRealtimeMs` | Clock skew measurement |
| `client_leave` | `sessionId`, `participantId` | Graceful leave |

**Server → client**

| `type` | Payload |
| --- | --- |
| `server_welcome` | `protocolVersion`, `sessionId`, `participantId`, `role` (`HOST`\|`GUEST`), `isPending`, `settings` |
| `join_request` | `sessionId`, `participant` — sent to the host when someone asks to join |
| `participant_joined` / `participant_left` | `sessionId`, `participant` / `participantId`, `reason?` |
| `room_state` | `state` — relayed to every participant |
| `host_transferred` | `sessionId`, `participantId` |
| `control_request` / `add_track_request` | as above, relayed to the host |
| `heartbeat_pong` | `sessionId`, `pingId`, `clientElapsedRealtimeMs`, `serverElapsedRealtimeMs` |
| `server_error` | `sessionId?`, `message`, `code?` |

Room state payload (`TogetherRoomState`):

```jsonc
{ "sessionId": "…", "hostId": "…",
  "participants": [ { "id": "…", "name": "…", "isHost": false,
                      "isPending": false, "isConnected": true } ],
  "settings": { "allowGuestsToAddTracks": true, "allowGuestsToControlPlayback": false,
                "requireHostApprovalToJoin": false },
  "queue": [ { "id": "…", "title": "…", "artists": ["…"],
               "durationSec": 213, "thumbnailUrl": null } ],
  "queueHash": "…", "currentIndex": 0, "isPlaying": true, "positionMs": 42117,
  "repeatMode": 0, "shuffleEnabled": false, "sentAtElapsedRealtimeMs": 123456789 }
```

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

The server is mostly a **dumb relay with a participant registry**:

1. On `client_hello`, validate `sessionKey`, assign a `participantId`, reply with
   `server_welcome`, then broadcast `participant_joined` (or `join_request` when
   `requireHostApprovalToJoin` is set and the guest is pending).
2. Forward `room_state` from the host to everyone else. Guests never author it.
3. Forward `control_request`, `add_track_request`, `host_transfer`, `kick`, `ban`
   from guests to the host; forward `join_decision` from the host to the target
   guest and to the room.
4. On disconnect, broadcast `participant_left` and drop the participant.
5. Enforce the bearer token on the HTTP and WS surfaces, and rate-limit session
   creation.

The client sends WebSocket pings every 25 s — keep read timeouts above that.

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
| Joins then instantly *Disconnected* | Server closed the socket: rejected `sessionKey`, protocol mismatch, or an idle timeout under 25 s |

---

## 4. Related code

| Area | File |
| --- | --- |
| Endpoint resolution, URL/token helpers | `app/src/main/kotlin/moe/rukamori/archivetune/together/TogetherOnlineEndpoint.kt` |
| REST client | `app/src/main/kotlin/moe/rukamori/archivetune/together/TogetherOnlineApi.kt` |
| Host WebSocket client | `app/src/main/kotlin/moe/rukamori/archivetune/together/TogetherOnlineHost.kt` |
| Guest WebSocket client | `app/src/main/kotlin/moe/rukamori/archivetune/together/TogetherClient.kt` |
| Wire protocol | `app/src/main/kotlin/moe/rukamori/archivetune/together/TogetherMessages.kt` |
| Service entry points | `app/src/main/kotlin/moe/rukamori/archivetune/playback/together/MusicServiceTogether.kt` |
| Settings UI | `app/src/main/kotlin/moe/rukamori/archivetune/ui/screens/settings/together/MusicTogetherScreen.kt`, `MusicTogetherOnlineServerDialog.kt` |
