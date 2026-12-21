# YumaPlayer relay server

The **Music Together** relay: a small Node.js service that lets one *host* and
many *guests* share a listening session. It never touches audio — it stores a
room state (queue, current track, play/pause, position) and forwards JSON
messages between participants over WebSocket.

Both clients use the same relay:

- **YumaPlayer for Android** — host or guest
- **Spicetify extension** (`listen-together`) — host or guest on desktop Spotify

## Requirements

- Node.js **18 or newer**
- A publicly reachable HTTP(S) endpoint (a VPS, a home server with a tunnel,
  Render/Fly.io, etc.). Plain `http` works on a LAN; use HTTPS/WSS on the
  public internet.

## Quick start

```bash
cd server
npm ci
TOGETHER_BEARER_TOKEN="$(openssl rand -hex 32)" node server.js
```

On Windows PowerShell:

```powershell
cd server
npm ci
$env:TOGETHER_BEARER_TOKEN = "$(openssl rand -hex 32)"   # or any long random string
node server.js
```

The relay speaks **protocol v2** (`PROTOCOL_VERSION = 2`); older clients are
rejected with `PROTOCOL_MISMATCH` and must be updated together with the relay.

The relay listens on `PORT` (default `8080`) and prints:

```
YumaPlayer relay listening on port 8080
```

Check it with `curl http://localhost:8080/healthz` →
`{"ok":true,"sessions":0,"uptimeSec":3}`.

Then in the app/extension settings enter:

| Setting | Value |
| --- | --- |
| Relay server URL | `https://your-host.example` (no `/v1` suffix needed) |
| Bearer token | the exact `TOGETHER_BEARER_TOKEN` value |

> The token is **required**. The relay refuses to start without it and never
> logs it. Choose something long and random; it is the only thing protecting
> your relay from strangers.

## Configuration

| Variable | Required | Default | Meaning |
| --- | --- | --- | --- |
| `TOGETHER_BEARER_TOKEN` | yes | — | Shared secret used by every REST and WebSocket request |
| `PORT` | no | `8080` | HTTP listen port |
| `TOGETHER_SESSION_GRACE_MS` | no | `150000` | Reconnect grace for host/guest sockets before an offline host ends the room or a disconnected guest is dropped |
| `TOGETHER_HOST_URL`¹ | no | — | Not used by the server itself |

¹ Some platforms inject `PORT`; the relay trusts `X-Forwarded-Proto` /
`X-Forwarded-Host` to build the `ws(s)://` URL it hands to clients, so put it
behind a reverse proxy that sets those headers.

## Endpoints

| Method | Path | Auth | Purpose |
| --- | --- | --- | --- |
| `GET` | `/healthz` | none | Liveness probe |
| `POST` | `/v1/together/sessions` | bearer | Create a session → `sessionId`, 6-char `code`, `hostKey`, `guestKey`, `wsUrl` |
| `POST` | `/v1/together/sessions/resolve` | bearer | Look up a session by `code` → `sessionId`, `guestKey`, `wsUrl` |
| `WS` | `/v1/together/ws` | bearer **or** `?token=` | Relay channel (host and guests) |

Browsers cannot set headers on a WebSocket handshake, so the Spicetify
extension passes the token as `?token=`; the server accepts either form.

## Reverse proxy / TLS

Example nginx location block (TLS terminated by nginx/Certbot):

```nginx
location / {
    proxy_pass http://127.0.0.1:8080;
    proxy_http_version 1.1;
    proxy_set_header Upgrade $http_upgrade;
    proxy_set_header Connection "upgrade";
    proxy_set_header Host $host;
    proxy_set_header X-Forwarded-Proto $scheme;
    proxy_set_header X-Forwarded-Host $host;
    proxy_read_timeout 90s;
}
```

Any proxy that forwards WebSocket upgrades, `Host`, and `X-Forwarded-Proto`
works. Without `X-Forwarded-Proto: https` the relay advertises `ws://`, which
browsers block on an HTTPS page.

## Hosting platforms

- **Render / Fly.io / Railway**: deploy this directory as a Node service, set
  `TOGETHER_BEARER_TOKEN` as a secret. The relay binds `0.0.0.0` on `PORT`.
- **Docker**: `FROM node:20-alpine`, copy `server/`, `npm ci --omit=dev`,
  `CMD ["node","server.js"]`.
- **Home server**: run it behind Caddy/Tailscale Funnel/Cloudflare Tunnel.

## Limitations (by design)

- **In-memory only.** Sessions live in a `Map`; a restart drops them, and there
  is no database or account system.
- **One instance.** Do not run multiple replicas behind a load balancer without
  sticky sessions — a guest must reach the process that holds the session.
- **No persistence or history.** Room state is forwarded, never stored.
- **Host disconnect grace.** Guests receive `host_offline` and keep playing;
  the session stays alive for 150 s (`TOGETHER_SESSION_GRACE_MS`) so the host
  can reconnect (`host_online`). An explicit leave or grace expiry ends the
  room and guests receive `HOST_ENDED`.
- **Latest-wins forwarding.** `room_state` frames are coalesced per guest under
  socket backpressure (only the newest snapshot is kept), so slow links never
  drain a stale backlog.
- **No rate limiting.** The token is the only gate; keep it private.

## Tests

```bash
cd server
npm test
```

## Troubleshooting

| Symptom | Cause |
| --- | --- |
| `TOGETHER_BEARER_TOKEN is required` | Start the process with the variable set |
| `Unauthorized` (401) | Token mismatch between relay and client |
| Join fails with a connection error, REST works | Proxy is not forwarding WebSocket upgrades |
| Guest connects but stays silent | `ws://` advertised on an HTTPS page — fix `X-Forwarded-Proto` |
| Code not found after a while | Relay restarted (sessions are in memory) |

## License

GPL-3.0, same as YumaPlayer. Protocol documentation lives in
`docs/development/TOGETHER_SELF_HOSTING.md`.
