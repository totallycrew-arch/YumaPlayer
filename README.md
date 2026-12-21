<div align="center">

<img src="assets/yuma_logo.png" width="240" height="240" alt="YumaPlayer Icon" style="border-radius: 28px; box-shadow: 0 8px 24px rgba(0,0,0,0.3);" />

  <h1>YumaPlayer (Yuma)</h1>

  <p>
    <strong>An open-source Android music player combining YouTube Music, Spotify discovery, lossless FLAC playback, and smart automix.</strong>
  </p>

  <p>
    <a href="#-showcase">Showcase</a> •
    <a href="#-features">Features</a> •
    <a href="#-yuma-music-together-listen-together">Listen Together</a> •
    <a href="#-flavors">Flavors</a> •
    <a href="#-download">Download</a> •
    <a href="#-building-from-source">Build</a> •
    <a href="#-contributing">Contributing</a> •
    <a href="#-support">Support</a>
  </p>

  <div>
    <img src="https://img.shields.io/github/v/release/MuwMx/YumaPlayer?style=for-the-badge&color=6366f1&labelColor=1e1e2e&logo=github" alt="Latest Release" />
    <img src="https://img.shields.io/github/stars/MuwMx/YumaPlayer?style=for-the-badge&color=6366f1&labelColor=1e1e2e&logo=github" alt="GitHub Stars" />
    <img src="https://img.shields.io/github/downloads/MuwMx/YumaPlayer/total?style=for-the-badge&color=6366f1&labelColor=1e1e2e&logo=github" alt="Downloads" />
    <img src="https://img.shields.io/badge/License-GPLv3-6366f1?style=for-the-badge&logo=gnu&logoColor=white&labelColor=1e1e2e" alt="License: GPLv3" />
    <img src="https://img.shields.io/badge/Platform-Android%208.0%2B-3DDC84?style=for-the-badge&logo=android&logoColor=white&labelColor=1e1e2e" alt="Android 8.0+" />
    <a href="https://t.me/yumaplayer"><img src="https://img.shields.io/badge/Telegram-Community-2CA5E0?style=for-the-badge&logo=telegram&logoColor=white&labelColor=1e1e2e" alt="Telegram" /></a>
    <a href="https://muwmx.github.io/yuma-web/"><img src="https://img.shields.io/badge/Website-Live_Showcase-6366f1?style=for-the-badge&logo=googlechrome&logoColor=white&labelColor=1e1e2e" alt="Live Showcase" /></a>
  </div>

</div>

---

## 🌟 About

YumaPlayer started as a heavy rework of ArchiveTune, picking up ideas along the way from Metrolist, SimpMusic, PixelPlayer, Meld, and Stash. It puts your YouTube Music library, Spotify recommendations, lossless FLAC streams, and local files in one Android app.

There are no ads, no subscriptions, and no analytics SDKs. Credentials stay on your device. Discord Rich Presence is enabled by default, and optional features like Together, Last.fm, and ListenBrainz only talk to external servers when you turn them on. Details are in [PRIVACY.md](PRIVACY.md).

> 🌐 Want to poke at the UI first? There is an interactive web demo of the dual-deck crossfade, synced lyrics, and layout at **[muwmx.github.io/yuma-web](https://muwmx.github.io/yuma-web/)**.

<div align="center">
  <img src="assets/yuma_readme.png" alt="Yuma" width="380" />
</div>

---

## 📸 Showcase

<div align="center">
  <table>
    <tr>
      <td width="33%" align="center">
        <img src="assets/screenshots/fullplayer.png" alt="Full Player" width="100%" style="border-radius: 16px;" /><br />
        <sub><b>Player (Card Cover)</b></sub>
      </td>
      <td width="33%" align="center">
        <img src="assets/screenshots/fullplayer2.png" alt="Full-Bleed Player" width="100%" style="border-radius: 16px;" /><br />
        <sub><b>Player (Full-Bleed Cover)</b></sub>
      </td>
      <td width="33%" align="center">
        <img src="assets/screenshots/lyrics_screen.png" alt="3-Tier Lyrics" width="100%" style="border-radius: 16px;" /><br />
        <sub><b>3-Tier Synced Lyrics</b></sub>
      </td>
    </tr>
    <tr>
      <td width="33%" align="center">
        <img src="assets/screenshots/main_screen.png" alt="Home Screen" width="100%" style="border-radius: 16px;" /><br />
        <sub><b>Home &amp; Recap</b></sub>
      </td>
      <td width="33%" align="center">
        <img src="assets/screenshots/artist_screen.png" alt="Artist Screen" width="100%" style="border-radius: 16px;" /><br />
        <sub><b>Artist Page</b></sub>
      </td>
      <td width="33%" align="center">
        <img src="assets/screenshots/queue.png" alt="Queue" width="100%" style="border-radius: 16px;" /><br />
        <sub><b>Queue</b></sub>
      </td>
    </tr>
    <tr>
      <td width="33%" align="center">
        <img src="assets/screenshots/spotify.png" alt="Spotify Home" width="100%" style="border-radius: 16px;" /><br />
        <sub><b>Spotify Home</b></sub>
      </td>
      <td width="33%" align="center">
        <img src="assets/screenshots/spotify_dailymix.png" alt="Spotify Mixes" width="100%" style="border-radius: 16px;" /><br />
        <sub><b>Mixes &amp; Recommendations</b></sub>
      </td>
      <td width="33%" align="center">
        <img src="assets/screenshots/spotify_radio.png" alt="Daily Mix Playlist" width="100%" style="border-radius: 16px;" /><br />
        <sub><b>Daily Mix Playlist</b></sub>
      </td>
    </tr>
  </table>
</div>

### 🎬 Quick Walkthrough

https://github.com/user-attachments/assets/b2ccca2e-7772-45c5-a5e8-ce7be90d10a0

---

## ✨ Features

### 🎛️ Audio engine and transitions
- True gapless and overlapping playback running on two synced audio decks.
- Three transition modes: regular Crossfade, beat-aware Crossmix, and Smart Automix with automatic intro/outro cue points, BPM matching, and bass-swap filtering.
- Built-in system equalizer plus a 20-band Parametric EQ, loudness normalization, pitch/tempo controls, and a sleep timer.
- Persistent audio session ID across tracks so external equalizers like Poweramp stay hooked during transitions.
- 24-bit PCM pipeline, custom Opus decoding fallback, native FLAC duration handling, stall recovery, and prefetching for the next track.

### 🔄 Spotify and YouTube Music
- Browse Spotify albums, Daily Mixes, Discover Weekly, and playlists with deduplicated results and localized metadata.
- Full YouTube Music search, charts, moods, genres, radio stations, and fast channel switching.
- Optional SponsorBlock support covering 9 categories, off by default, with a custom API URL option.

### 🎧 Lossless and local files
- Streams and caches FLAC tracks through Monochrome by default, with custom relay URL support. QBDLX is also supported if you supply your own token (see [DECISIONS.md](docs/architecture/DECISIONS.md)).
- When a track is not available in lossless, playback falls back to YouTube Music Opus or AAC.
- Local file playback for FLAC, MP3, AAC, OGG, and WAV.

### 🎬 Video and visuals
- YouTube video mode with fullscreen playback, inline video in the player sheet, and optional auto-play.
- Prefers Official Music Videos over Canvas loops when available, with cached loops up to 4K.
- Adaptive artwork glow around the active album cover.

### 🎤 Lyrics and translation
- Three-tier live lyrics showing original script, romanization, and translation at the same time.
- Word-by-word and line-by-line sync pulled from LRCLIB, Kugou, BetterLyrics, SimpMusic, Unison, and YouLyPlus.
- On-the-fly AI translation inside the player and shareable quote cards.

### 🧭 Discovery, social, and setup
- Built-in ShazamKit song recognition with saved history.
- Last.fm and ListenBrainz scrobbling, plus Discord Rich Presence (enabled by default).
- Together mode for synced listening sessions with friends over an external server when enabled.
- Guided first-run setup with backup restore.

### 🎨 UI and customization
- 14 home background presets, including pixel snow (default), dot grid, and aurora.
- Draggable floating navigation dock that hides on scroll, paired with a gesture-driven player sheet, blur overlays, and a quick swipe tutorial.
- Spoiler particle veil for hiding API keys and tokens on screen, plus dynamic colors pulled from album art.

---

## 🎧 Yuma Music Together (Listen Together)

**Yuma Music Together** is the fork's synced listening mode: one person hosts a
room and everyone else follows the same queue, track, play/pause state, and
position in real time. It works **between Android devices** and **between
YumaPlayer and desktop Spotify** through the Spicetify extension, in either
direction — Android can host while Spotify joins, or Spotify can host while
Android joins. The host may also run on a LAN without any server or use a
self-hosted relay to listen together from anywhere.

Audio never goes through the relay: each device plays its own stream and only
lightweight JSON room state (`queue`, `currentIndex`, `isPlaying`, `positionMs`,
participant list, settings) is exchanged.

### ✨ What's included

| Area | Features |
| --- | --- |
| **Listening together** | Real-time synced queue, current track, play/pause state, seek position, shuffle, and repeat; Android hosts broadcast every 500 ms and guests smoothly reconcile playback. |
| **Sessions** | Create a room as **host** or join as **guest**; short session codes and shareable `yuma://` join links; **LAN** sessions work offline on the same Wi-Fi, **Online** sessions work across networks through a relay. |
| **Host controls** | Choose whether guests can **add songs**, whether guests can **control playback**, and whether new guests **require host approval**; change the live toggles while hosting. |
| **Moderation** | Approve or reject pending joins, **kick** or **ban** guests, and **transfer host** ownership to another participant. |
| **Guest controls** | Guests can request play/pause and track skips (when the host allows it), search/request tracks to **Play next** or **Add to queue**, and follow host-driven queue/playback changes; the request/echo guards keep the host and guest from fighting over state. |
| **Cross-platform** | Android ↔ Android, Android ↔ Spicetify (desktop Spotify), and Spicetify ↔ Spicetify. Track ids are compared canonically (`spotify:<id>`, `spotify:track:<id>`, and bare Spotify ids all match), so platform differences don't break joins, control requests, or queue matching. |
| **Reliability** | Automatic WebSocket heartbeat/reconnect handling, recoverable reconnect after network drops, terminal handling for kick/ban/decline, and persistent session state while hosting; Android keeps the session alive in the background via the media service. |
| **Visibility** | Participant roster with roles and connected count, current playback and queue summary, session **activity log**, and in-app/extension toasts for joins, leaves, approvals, and errors. |
| **Self-hosting** | A small open-source Node.js relay (~300 lines, in-memory, no database) with a required bearer token, REST session create/resolve, WebSocket relay, CORS, and browser `?token=` WebSocket auth. |

### 1) Set up the relay server (for Online sessions)

LAN sessions don't need a server: the hosting device runs the built-in
`TogetherServer` and shares a link on the local network. To listen together
across the internet, deploy the relay in [`server/`](server/server.js).

**Requirements:** Node.js 18 or newer, and a publicly reachable HTTP(S)
endpoint (VPS, home server with a tunnel, Render/Fly.io/Railway, etc.). Use
HTTPS/WSS on the public internet.

```bash
cd server
npm ci
TOGETHER_BEARER_TOKEN="$(openssl rand -hex 32)" node server.js   # listens on :8080
```

PowerShell:

```powershell
cd server
npm ci
$env:TOGETHER_BEARER_TOKEN = "$(openssl rand -hex 32)"
node server.js
```

**Environment variables**

| Variable | Required | Default | Purpose |
| --- | --- | --- | --- |
| `TOGETHER_BEARER_TOKEN` | **Yes** | — | Shared secret checked on every REST call and WebSocket upgrade. The relay refuses to start without it and never logs it. |
| `PORT` | No | `8080` | HTTP listen port. |

Check it with `curl http://localhost:8080/healthz` (expects
`{"ok":true,"sessions":0,"uptimeSec":…}`). The relay trusts
`X-Forwarded-Proto` and `X-Forwarded-Host`, so terminate TLS and forward
WebSocket upgrades through a reverse proxy. Example nginx block:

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

Caddy, Cloudflare Tunnel, Render, Fly.io, Railway, or Docker
(`FROM node:20-alpine`, copy `server/`, `npm ci --omit=dev`,
`CMD ["node","server.js"]`) all work as long as WebSocket upgrades and the
forwarded headers are preserved. Without `X-Forwarded-Proto: https` the relay
advertises `ws://`, which browsers block from an HTTPS page.

Relay behavior and limits by design:

- **In-memory only** — sessions live in a `Map`; restarting drops them, and a
  host disconnect ends the room.
- **Single instance** — don't run multiple replicas behind a load balancer
  without sticky sessions.
- **No persistence/history** — room state is forwarded, never stored, and
  audio is never seen.
- **Token is the only gate** — there is no account system or built-in rate
  limiting, so keep the token long, random, and private.
- **Endpoints** — `POST /v1/together/sessions` (create),
  `POST /v1/together/sessions/resolve` (look up by code),
  `WS /v1/together/ws` (relay channel; accepts `Authorization: Bearer <token>`
  or `?token=<token>` for browsers).

The same server kit is also published in the
[`listen-together`](https://github.com/totallycrew-arch/listen-together)
repository; protocol details and implementation notes are in
[`server/README.md`](server/README.md) and
[`docs/development/TOGETHER_SELF_HOSTING.md`](docs/development/TOGETHER_SELF_HOSTING.md).

### 2) Set up YumaPlayer (Android)

Install a fork build from
[Releases](https://github.com/totallycrew-arch/YumaPlayer/releases) (the fork
uses a `.fork` application id suffix, so it can coexist with the official
`re.muwmix.yuma` app).

1. Open **Music Together** from the toolbar overflow menu.
2. Choose **Online** (or **LAN** for same-network listening).
3. Tap **Online server** and fill in:
   - **Server address** — your relay base URL, e.g.
     `https://together.example.com` (no `/v1` suffix needed; `ws://`/`wss://`
     pasted values are normalized automatically). Leave blank to fall back to
     the build's built-in default/discovery.
   - **Access token** — the exact `TOGETHER_BEARER_TOKEN` value. Leave blank
     to use the token the build was compiled with.
4. Set a **Display name** that other participants will see.
5. **Host a session** — optionally enable *Guests can add songs*, *Guests can
   control playback*, and *Require approval before guests join* — then tap to
   start. Share the session **code** or **link** that appears.
6. **Join a session** — paste the shared link or enter the session code and
   tap join. If the host requires approval, wait for approval. On LAN, use the
   shared `yuma://` link on the same network instead of a relay address.

Both the server address and token are stored locally in DataStore
(`together_online_server_url` / `together_online_token`) and apply to hosting
and joining. A configuration with neither a user-entered server/token, nor a
reachable discovery default, nor a compiled-in token fails with a clear setup
message. For release builds, `TOGETHER_BEARER_TOKEN` can be supplied through
`local.properties` or CI secrets; **never commit tokens**.

While hosting, keep Yuma open/playing in the background — the Android media
service maintains the session and keeps broadcasting state. Guests can send
play/pause and skip requests (if allowed), add tracks to the queue (if
allowed), and see participants and activity in the room screen.

### 3) Set up the Spicetify extension (desktop Spotify)

The **yuma-together** Spicetify extension adds Music Together to desktop
Spotify as a guest (join a code and play along) or as a host (use Spotify's
own queue as the room queue).

**Install from a release**

1. Download `yuma-together.js` from
   [`listen-together` Releases](https://github.com/totallycrew-arch/listen-together/releases).
2. Copy it into your Spicetify extensions directory:
   - Windows: `%APPDATA%\spicetify\Extensions\`
   - Linux/macOS: `~/.config/spicetify/Extensions/`
3. Enable it and apply:

   ```bash
   spicetify config extensions yuma-together.js+
   spicetify apply
   ```

`spicetify apply` hot-reloads extensions — no Spotify restart is needed.

**Build from source** (inside `spicetify/`):

| Command | Purpose |
| --- | --- |
| `npm install` | Install pinned build dependencies |
| `npm run build` | Bundle `src/index.js` → `dist/yuma-together.js` |
| `npm run deploy` | Build and copy into `%APPDATA%\spicetify\Extensions` |
| `npm run watch` | Rebuild on change |
| `npm test` | Run protocol, sync, control, host, and wire-conformance tests |

**Configure and use**

1. Open **Profile menu → Music Together…**.
2. Fill in:
   - **Relay server URL** — your relay, e.g. `https://together.example.com`.
     The extension ships with **no default** and never points at anyone's
     server unless you enter one.
   - **Bearer token** — the relay's `TOGETHER_BEARER_TOKEN`.
   - **Display name** — shown to other participants.
   - **Session code** (to join) and host settings (to host) as needed.
3. **Join session** — enter the host's session code. Pending approval and
   kick/decline notices appear as notifications; with host approval required,
   wait for the host to approve.
4. **Host session** — choose host settings, then start. The modal reopens onto
   the hosting panel with the session code, **Copy** button, live toggles for
   *Guests can control playback* and *Guests can add tracks*, a participant
   roster with **Approve**/**Decline** and **Kick** actions, and **End
   session** (which closes the room for everyone).

Host behavior: Spotify's queue (played history + current + next) is broadcast
every 500 ms with shuffle/repeat/position; guest `control_request` and
`add_track_request` messages are applied only when the room settings allow
them. Guest behavior: play/pause and skips are forwarded only with host
permission (with echo suppression, a pending guard, and auto-advance
detection so the guest and host don't fight), and track matching uses
canonical Spotify/YouTube ids plus title/artist/duration verification when
resolving an Android guest's track. Hosting and joining are exclusive — one
extension instance is one role at a time. Settings are stored locally through
`Spicetify.LocalStorage`.

> **Note** — Chromium throttles timers when the Spotify window is hidden, so
> hosting with Spotify minimised/fully covered slows the 500 ms broadcast.
> Inbound guest requests are socket-driven and still apply immediately.

### 🔧 Troubleshooting

| Symptom | Likely cause |
| --- | --- |
| *Online server isn't configured yet* | No server address entered, no discovery/default reachable, and no cached value — set the address under **Online server**. |
| *No access token — add one under "Online server"* | Token field is blank and the build was compiled without `TOGETHER_BEARER_TOKEN`. |
| `Unauthorized` (401) | Token mismatch between relay and client. |
| Join fails with a connection error while REST works | Reverse proxy is not forwarding WebSocket upgrades. |
| Guest connects but stays silent | Proxy advertises `ws://` on an HTTPS page — set `X-Forwarded-Proto: https`. |
| *Session not found* (404) | Wrong/expired code, or host and guest point at different relays. |
| Code not found after a while | Relay restarted — sessions are in memory. |
| Joins then instantly disconnects | Rejected session key, protocol mismatch, or idle timeout under the 25 s heartbeat. |
| *Guest control is disabled by the host* | Room setting `allowGuestsToControlPlayback` is off. |

**Related docs:** [`server/README.md`](server/README.md),
[`spicetify/README.md`](spicetify/README.md),
[`TOGETHER_SELF_HOSTING.md`](docs/development/TOGETHER_SELF_HOSTING.md), and
[`DESKTOP_LISTEN_ALONG_PLAN.md`](docs/development/DESKTOP_LISTEN_ALONG_PLAN.md).

---

## 📱 Flavors

Requires **Android 8.0+ (`minSdk 26`)**.

| Variant | Notes |
| :--- | :--- |
| **`gms` (default)** | Includes Google Play Services and Google Cast / Chromecast support |
| **`foss`** | No proprietary Google Play Services or Cast dependencies |
| **Form factors** | Phones and tablets, Android Auto, and Glance home screen widgets |
| **ABIs** | `universal`, `arm64`, `armeabi`, `x86`, `x86_64` |

---

## 📥 Download

<div align="center">
  <table>
    <thead>
      <tr>
        <th align="center">GitHub Releases</th>
        <th align="center">Telegram</th>
        <th align="center">Canary</th>
        <th align="center">Obtainium</th>
      </tr>
    </thead>
    <tbody>
      <tr>
        <td align="center">
          <a href="https://github.com/MuwMx/YumaPlayer/releases/latest">
            <img src="https://img.shields.io/badge/GitHub_Releases-Download_APK-7C4DFF?style=for-the-badge&logo=github" height="40" alt="GitHub Releases">
          </a>
        </td>
        <td align="center">
          <a href="https://t.me/yumaplayer">
            <img src="https://img.shields.io/badge/Telegram-Channel-2CA5E0?style=for-the-badge&logo=telegram&logoColor=white" height="40" alt="Get on Telegram">
          </a>
        </td>
        <td align="center">
          <a href="https://github.com/MuwMx/YumaCanary/releases">
            <img src="https://img.shields.io/badge/YumaCanary-Bleeding_Edge-FF6D00?style=for-the-badge&logo=git" height="40" alt="Canary Channel">
          </a>
        </td>
        <td align="center">
          <a href="https://apps.obtainium.imranr.dev/redirect?r=obtainium://add/https://github.com/MuwMx/YumaPlayer">
            <img src="https://img.shields.io/badge/Obtainium-Auto_Updates-purple?style=for-the-badge&logo=android" height="40" alt="Add to Obtainium">
          </a>
        </td>
      </tr>
    </tbody>
  </table>
</div>

---

## ⚙️ Account Setup

You can use YumaPlayer without logging in. Sign in only if you want your playlists, likes, and recommendations synced.

### 🎵 Spotify
1. Open **Settings → Account → Spotify → Log In**.
2. Sign in with Email + OTP, Password, or Google. Old `sp_dc` / `sp_key` sessions are cleared automatically on restore.

### 📺 YouTube Music
- **Google login:** Open **Settings → Account → YouTube** and sign in through the in-app sheet.
- **Manual cookies:** If you prefer pasting cookies directly, go to **Settings → Account → Token Editor**.

---

## 🌍 Translations

Translations are managed on [Hosted Weblate](https://hosted.weblate.org/engage/yumaplayer/). No coding or Git needed, just pick a language and translate in your browser.

<div align="center">
  <a href="https://hosted.weblate.org/engage/yumaplayer/">
    <img src="https://hosted.weblate.org/widgets/yumaplayer/-/multi-auto.svg" alt="Translation status" />
  </a>
</div>

---

## 🛠️ Building from Source

Needs Android Studio with AGP 9.x support, JDK 21, and Android SDK 37 (`compileSdk` / `targetSdk` 37, `minSdk` 26).

```bash
git clone [https://github.com/MuwMx/YumaPlayer.git](https://github.com/MuwMx/YumaPlayer.git)
cd YumaPlayer

# GMS universal APK
./gradlew assembleGmsMobileUniversalRelease

# FOSS universal APK
./gradlew assembleFossMobileUniversalRelease

# Output: app/build/outputs/apk/<flavor>/release/
```

If you are digging into the codebase, it is split into 22 modules using Jetpack Compose, Media3/ExoPlayer, Ktor/OkHttp with SOCKS5 proxy support, Room, and DataStore. All the internal details live in the docs:

- [Architecture overview](docs/architecture/ARCHITECTURE.md)
- [Module catalog](docs/architecture/MODULES.md)
- [Decision records](docs/architecture/DECISIONS.md)
- [Design system](docs/design/YDS.md) and [component guide](docs/design/COMPONENT_GUIDE.md)
- [Coding rules](docs/development/YUMA_RULES.md)
- [Privacy policy](PRIVACY.md)

---

## 💡 Contributing

Bug reports, PRs, and translations are all welcome. Check [CONTRIBUTING.md](CONTRIBUTING.md) before opening a PR, or jump straight into [Weblate](https://hosted.weblate.org/engage/yumaplayer/) to help with localization.

<div align="center">
  <a href="https://github.com/MuwMx/YumaPlayer/graphs/contributors">
    <img src="https://contrib.rocks/image?repo=MuwMx/YumaPlayer" alt="Contributors" />
  </a>
</div>

---

## 🤝 Credits

Built on top of and inspired by a lot of good open-source work:

- [ArchiveTune](https://github.com/rukamori/ArchiveTune) for the playback foundation, settings base, and core layout.
- [Meld](https://github.com/FrancescoGrazioso/Meld) for the Spotify hybrid integration.
- [Mochy Music](https://github.com/realidkroo/Mochy-Music) for UI themes and visual components.
- [Stash](https://github.com/rawnaldclark/Stash) for lossless FLAC streaming and download ideas.
- [Metrolist](https://github.com/mostafaalagamy/Metrolist) and [SimpMusic](https://github.com/maxrave-dev/SimpMusic) for early lyrics parsing and UI ideas.
- [PixelPlayer](https://github.com/theovilardo/PixelPlayer) for swipe mechanics and queue design.
- [QBDLX](https://github.com/ImAiiR/QobuzDownloaderX) for the lossless streaming backend.
- [LRCLIB](https://lrclib.net/) and [BetterLyrics](https://better-lyrics.boidu.dev/) for open synced lyrics databases.

---

## ☕ Support

YumaPlayer is free and open source. If you want to buy me a coffee:

- **Solana (SOL, USDT, USDC):** `DT3ckdbNuiQMR1mrCpBXCMrhLB19GckVv3YfxsLLiF8z`
- **PayPal:** `muwmix.coffee@gmail.com`

---

## 📈 Star History

<p align="center">
  <a href="https://star-history.com/#MuwMx/YumaPlayer&Date">
    <img src="https://api.star-history.com/svg?repos=MuwMx/YumaPlayer&type=Date&theme=dark" alt="Star History Chart" width="100%" />
  </a>
</p>

---

## ⚖️ License

Licensed under **GNU General Public License v3.0 (GPLv3)**. You can copy, modify, and redistribute the code as long as you keep copyright notices and release derivatives under the same license.

YumaPlayer is an independent third-party client and is **not affiliated with, endorsed by, or sponsored by Google LLC, YouTube Music, or Spotify AB**.

---

<div align="center">
    Crafted with ❤️ and attention to every frame. Enjoy the music! 🎵
</div>