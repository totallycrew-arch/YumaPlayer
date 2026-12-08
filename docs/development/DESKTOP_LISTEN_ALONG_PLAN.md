# YumaPlayer Desktop Listen-Along — Spicetify Extension Plan

**Status:** Approved (2026-12-06); **pivoted to the Spicetify extension 2026-12-07 (ADR-017)**.
T0 feasibility spikes green 2026-12-07; **T1 (guest) done 2026-12-07** (`51d1c742`);
**T2 (host) done 2026-12-08** (`b57eb60d`) — both roles verified E2E over the production relay.
**Current work: T3 (polish).**

The pre-pivot Compose Multiplatform plan (Phases 0–6, `:desktop` CMP app) is archived in
[`DESKTOP_CMP_PLAN_ARCHIVE.md`](./DESKTOP_CMP_PLAN_ARCHIVE.md); its Phase 1–2 output — the
`:together` module — remains live and is the protocol spec. The extension is no longer a
feasibility theory: it runs as the real desktop client.

**Scope:** Online relay only (Music Together over a relay server). LAN sessions are
**deferred** — the shared code still moves so LAN can be enabled later with no porting.
**Related:** ADR-015, ADR-016, **ADR-017**, `CROSS_PLATFORM_LISTEN_TOGETHER_THEORY.md`,
`TOGETHER_SELF_HOSTING.md`, `YUMA_RULES.md`, `TECHSTACK.md` (§2c).

---

## 1. Goal

A Windows-first desktop client for YumaPlayer's existing **Music Together online relay**,
running as a **Spicetify extension inside desktop Spotify** (`spicetify/`, plain JS + esbuild).
Both roles:

- **Guest:** join a session by code, receive room state over WebSocket, play the current track
  locally in sync with the host (listen along).
- **Host:** create an online session, broadcast authoritative room state built from Spotify's
  own queue, approve/kick participants, gate guest control/adds.

Out of scope: LAN sessions (embedded `TogetherServer`), full player parity (library browse,
lyrics, downloads, DSP/Automix), macOS/Linux packaging.

## 2. Locked Decisions

| Concern | Decision |
| --- | --- |
| Vehicle | **Spicetify extension, in-repo `spicetify/` (ADR-017)** — plain JS + esbuild |
| Protocol code | `:together` (ADR-016) remains the spec; the extension re-implements it in JS behind JSON fixture conformance tests |
| Playback | Spotify's own engine — host mirrors Spotify's player state, guest applies incoming play/pause/seek; phone side reuses `SpotifyPlaybackResolver` |
| Track identity | Honest metadata + platform ids, listener-side native resolution; no Odesli (public API dead as of 2026-12-07) |
| Connection mode | Online relay only; relay accepts browser clients (`?token=` WS auth + CORS, `music-together-server@83c00d5b`) |
| Android app | Untouched behaviorally; `:app` keeps working via the `:together` dependency |

## 3. Target Architecture

```
 spicetify/  (JS extension — guest T1, host T2; esbuild bundle → %APPDATA%\spicetify\Extensions)
    │  speaks the relay protocol (spec: :together / TogetherMessages.kt, enforced by fixture tests)
    ├──▶ relay (Node/express+ws; patched 83c00d5b: ?token= WS auth + CORS reflection)
    ├──▶ Spotify client APIs (GraphQL pathfinder search / Player) — search, player state, controls
    └──▶ JS port of SpotifySearchScorer gates — YT-metadata → Spotify resolution

 :together (unchanged, ADR-016)  ◀── :app (Android host/guest, unchanged)
```

The extension consumes the protocol as a JS re-implementation under JSON fixture conformance
tests — not as a shared binary. The archived `:desktop` CMP architecture (Phases 0–2) lives in
[`DESKTOP_CMP_PLAN_ARCHIVE.md`](./DESKTOP_CMP_PLAN_ARCHIVE.md).

## 4. Phases

| Phase | Content | Exit criterion |
| --- | --- | --- |
| **T0** | Feasibility spikes: (a) CSP + relay + protocol from inside Spotify, (b) relay origin/auth acceptance, (c) track-identity bridge quality | ✅ Done 2026-12-07 — **3/3 green** (relay patch `83c00d5b` deployed; bridge 93% measured + `SpotifyPlaybackResolver` reuse) |
| **T1** | Extension **guest**: in-repo esbuild project (`spicetify/`), session resolve + WS join (`?token=`), room-state **apply loop** against the Spotify player (play/pause/seek, drift gate), YT→Spotify scorer-gate port + search, JSON conformance fixtures both directions, settings, **guest control** (play/pause + skip → `control_request`, echo/pending/gate guards mirroring Android) | ✅ Done 2026-12-07 — phone-hosted session audibly plays along in desktop Spotify in sync; PC-side pause/skip reaches the host (E2E verified over the production relay) |
| **T2** | Extension **host**: session create UI, mirror Spotify's player state → `room_state` broadcast cadence, join approvals, moderation; Spotify's own queue is the room queue | ✅ Done 2026-12-08 — PC hosts; criterion verified E2E over the production relay with a scripted guest (36 checks: `room_state` field set + 500 ms cadence, guest play/pause/seek/skip applied with actor attribution, add placement at end and play-next, approval → admitted, decline → rejected, kick → out). Android guest on a PC-hosted session verified 2026-12-08 (LDPlayer emulator, `gms·mobile·x86_64` debug): room track ids resolve to Spotify placeholders and play instead of falling into YouTube resolution. Host settings (guest control / add tracks / join approval) are configured **before** starting and carried into the session. |
| **T3** | Polish: sync/drift indicator, reconnect UX, match cache (mirror of `SpotifyMatchEntity`), unresolved-track placeholder states, distribution (install script / marketplace) + user docs | Feature-complete MVP; §9 verification green |

## 5. Dependencies & Infrastructure

No Gradle dependencies are added; `TECHSTACK.md` §2c documents the JS stack (approved with
ADR-017).

| Component | Version | Purpose |
| --- | --- | --- |
| esbuild | 0.28.2 (pinned in `spicetify/package.json`) | Bundle the extension |
| `ws` (dev-only harness) | npm latest | Protocol conformance / live spike harness (never bundled) |
| Relay patch | `music-together-server@83c00d5b` (deployed) | `?token=` WS query auth + CORS reflection for browser clients |

The `:desktop`-era libraries (compose, vlcj, koin — TECHSTACK §2b) are cataloged in
[`DESKTOP_CMP_PLAN_ARCHIVE.md`](./DESKTOP_CMP_PLAN_ARCHIVE.md); the extension does not use them.

## 6. Risks

| Risk | Mitigation |
| --- | --- |
| Spotify client updates break the Spicetify API | Keep the T0 spike extension as a canary; wrap every `Spicetify.*` call in one adapter module; re-run the T0 harness after client updates |
| Protocol drift: JS re-implementation vs `:together` | JSON fixture conformance tests in both directions (T1 exit criterion; YUMA_RULES §5) |
| Spotify Premium effectively required for on-demand playback | Document as a host/guest requirement; without Premium the extension degrades to state-mirroring only |
| ToS grey area (third-party client modification) | Accepted risk documented in the theory doc §8; relay stays private + token-gated |
| Bearer token in the WS upgrade URL (`?token=`) | HTTPS-only relay; header auth still enforced for native clients; relay never logs query strings |
| YT→Spotify match failures (covers, rarities, region gaps) | Duration + version-conflict gates ported from `SpotifySearchScorer`; unresolved tracks become explicit placeholders — never silent desync (YUMA_RULES §1.2) |
| Relay availability: needs server address + `TOGETHER_BEARER_TOKEN` | Extension settings allow override; token entered in the settings UI, never in code (YUMA_RULES §6) |
| Chromium throttles timers on a hidden page (host broadcast cadence) | Documented in `spicetify/README.md`; inbound requests are socket-driven and unaffected — only outgoing cadence slows when Spotify is occluded |

## 7. Verification (per YUMA_RULES §9)

- **T1–T2 (completed):** TARGETED — `node:test` unit suites (`npm test`, 135/135) plus the
  Kotlin `TogetherTrackIds` / guest-planner suites, covering the scorer port, apply-loop state
  machine, host state/control logic, and track-id normalization; JSON fixture conformance
  against `:together` wire models; live E2E over the production relay (phone host ↔ extension
  guest for T1; extension host ↔ scripted guest for T2, 36 checks; extension host ↔ Android
  guest for the track-id/playback path).
- **T3:** release checklist + FULL Android tier before tagging, since the extension ships
  alongside the app.
- Physical-device checks are N/A for the desktop side; audio/sync quality is validated by
  listening on the target Windows machine (extension) and the phone (Android).
