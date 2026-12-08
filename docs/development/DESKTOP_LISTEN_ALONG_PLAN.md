# YumaPlayer Desktop — Online Relay Listen-Along Plan

**Status:** Approved for implementation (2026-12-06). Phase 1 (`:together` extraction) completed 2026-12-06.
Phase 2 (`:desktop` skeleton + online relay integration) completed 2026-12-07 — targeted verification green
(`:desktop:test`, `:together:test`, `:app` compile/test-compile) **and** end-to-end verified against a live
relay: desktop joined an Android-created session and mirrored host play/pause/track-switch actions live.

**Pivoted 2026-12-07 (ADR-017):** the desktop listen-along vehicle is now a **Spicetify extension** inside
desktop Spotify (`spicetify/`), not the `:desktop` CMP app. T0 feasibility spikes ran green the same day:
(1) transport — Spotify CSP allows the relay, `CosmosAsync` reaches external origins; (2) protocol — relay
patched for browser clients (`?token=` WS query auth + CORS reflection, `music-together-server@83c00d5b`,
deployed) and the extension completes `client_hello → server_welcome`; (3) track identity — Odesli's API is
dead, metadata+native-search measured 93% (43/46) confirmed matches on a real user playlist, and the phone
side reuses the production `SpotifyPlaybackResolver` for the opposite direction. Phases 0–2 remain valid and
committed (`7647598b`); Phase 3's vlcj guest work is **shelved** (kept uncommitted) as a fallback reference
client. **Current work: T1–T3 (§6).**

**Scope:** Online relay only (Music Together over a relay server). LAN sessions are **deferred** — the
shared code still moves so LAN can be enabled later with no porting.
**Related:** ADR-015, ADR-016, **ADR-017**, `CROSS_PLATFORM_LISTEN_TOGETHER_THEORY.md`,
`TOGETHER_SELF_HOSTING.md`, `YUMA_RULES.md`, `TECHSTACK.md` (§2c).

---

## 1. Goal

A Windows-first desktop client for YumaPlayer's existing **Music Together online relay**. Since ADR-017
the vehicle is a **Spicetify extension** running inside desktop Spotify (`spicetify/`, plain JS + esbuild);
the Compose Multiplatform `:desktop` app delivered in Phases 0–2 is shelved as a fallback reference client.
Both vehicles target the same roles:

- **Guest:** join a session by code, receive room state over WebSocket, play the current track locally
  in sync with the host (listen along).
- **Host:** create an online session, select playlists to play, broadcast authoritative room state,
  approve/kick participants.

Out of scope for this plan: LAN sessions (embedded `TogetherServer`), full player parity (library
browse, lyrics, downloads, DSP/Automix), macOS/Linux packaging.

## 2. Locked Decisions

| Concern | Decision |
| --- | --- |
| Vehicle | **Spicetify extension, in-repo `spicetify/` (ADR-017)** — plain JS + esbuild; the `:desktop` CMP module from Phases 0–2 stays shelved as fallback |
| Protocol code | `:together` (ADR-016) remains the spec; the extension re-implements it in JS behind JSON fixture conformance tests (ADR-017) |
| Playback | Spotify's own engine — host mirrors Spotify's player state, guest applies incoming play/pause/seek; phone side reuses `SpotifyPlaybackResolver` |
| Track identity | Honest metadata + platform ids, listener-side native resolution; no Odesli (public API dead as of 2026-12-07) |
| Connection mode | Online relay only; relay accepts browser clients (`?token=` WS auth + CORS, `music-together-server@83c00d5b`) |
| Android app | Untouched behaviorally; `:app` keeps working via the `:together` dependency |
| Shelved | `:desktop` CMP + vlcj + Koin: Phases 0–2 committed (`7647598b`); Phase 3 vlcj guest code kept uncommitted |

## 3. Target Architecture

```
 spicetify/  (JS extension — guest T1, host T2; esbuild bundle → %APPDATA%\spicetify\Extensions)
    │  speaks the relay protocol (spec: :together / TogetherMessages.kt, enforced by fixture tests)
    ├──▶ relay (Node/express+ws; patched 83c00d5b: ?token= WS auth + CORS reflection)
    ├──▶ Spotify client APIs (GraphQL pathfinder search / Player) — search, player state, controls
    └──▶ JS port of SpotifySearchScorer gates — YT-metadata → Spotify resolution (T1)

 :together (unchanged, ADR-016)  ◀── :app (Android host/guest, unchanged)
 :desktop  (CMP + vlcj + Koin — SHELVED fallback; Phase 3 vlcj guest code kept uncommitted)
```

Phases 0–2 built the original `:desktop` architecture (retained as record): `:together` depends only on
Ktor, kotlinx-serialization, and coroutines (all already approved in `libs.versions.toml`). No Android, no
Compose, no DataStore. The extension consumes the same protocol as a JS re-implementation under JSON
fixture conformance tests — not as a shared binary.

## 4. Porting Map (15 files in `app/.../together/`)

| File | Destination | Work required |
| --- | --- | --- |
| `TogetherJson.kt` | `:together` | none (pure) |
| `TogetherLink.kt` | `:together` | none (pure) |
| `TogetherModels.kt` | `:together` | strip `@Immutable` (see §5.3) |
| `TogetherMessages.kt` | `:together` | strip `@Immutable` |
| `TogetherClock.kt` | `:together` | strip `@Immutable`; hosts `DefaultElapsedRealtimeMs` (§5.6) |
| `TogetherGuestPlaybackPlanner.kt` | `:together` | `internal` → `public` (used by `:app` queue gating) |
| `TogetherPlaybackSync.kt` | `:together` | `internal` → `public` (used by `:app` service coordinators) |
| `TogetherClient.kt` | `:together` | strip `@Immutable`; add `TogetherLog` + elapsed-clock seams (§5.5, §5.6) |
| `TogetherOnlineApi.kt` | `:together` | none (pure Ktor) |
| `TogetherOnlineHost.kt` | `:together` | strip `@Immutable`; inject error reporter + log (§5.2, §5.5); `connectionFailureMessage` → public |
| `TogetherOnlineEndpoint.kt` | `:together` | replace DataStore/`BuildConfig` with config-store interface (§5.1) |
| `TogetherServer.kt` | `:together` | inject elapsed-realtime clock (§5.6); kept for later LAN enablement |
| `MusicTogetherRepository.kt` | stays in `:app` | Android/DataStore/`MusicService`-coupled |
| `MusicTogetherUseCases.kt` | stays in `:app` | references `MusicService` |
| `MusicTogetherViewModel.kt` | stays in `:app` | Hilt/`Context`/`@StringRes`-coupled |

Test `TogetherOnlineEndpointTest` moves to `:together`, rewritten against a fake config store
(same assertions; no behavior change).

Phase 2 added one new shared file: `TogetherOnlineErrors.kt` (`classifyOnlineError` +
`TogetherOnlineErrorKind`) — extracted from `:app`'s `togetherOnlineErrorMessage` so Android and
desktop map one classification to their own localized strings (branch-for-branch identical to the
previous inline logic; 11 tests in `TogetherOnlineErrorsTest`).

## 5. Seams to Break (de-Androidizing)

1. **Config store:** `TogetherOnlineEndpoint` currently reads DataStore keys
   (`together_online_server_url`, token, endpoint cache) and `BuildConfig.TOGETHER_BEARER_TOKEN`.
   Extract a `TogetherOnlineConfigStore` interface (typed suspend reads/writes) consumed by the
   endpoint logic. `:app` implements it over the existing DataStore keys via a thin adapter
   (`DataStoreTogetherOnlineConfig`); `:desktop` implements it over a properties file.
   The default bearer token becomes an explicit `defaultBearerToken: String` parameter —
   `:app` passes `BuildConfig.TOGETHER_BEARER_TOKEN`, `:desktop` reads the same
   `TOGETHER_BEARER_TOKEN` key from `local.properties` at build time (YUMA_RULES §6: no secrets in code).
2. **Error reporting:** `TogetherOnlineHost` calls `utils.reportException` (Timber). Inject an
   `onError: (Throwable) -> Unit` constructor parameter; `:app` passes `::reportException`,
   `:desktop` passes a logger sink.
3. **`@Immutable` annotations:** stripped from all wire models/states in `:together`.
   Verified: no Composable in `:app/ui` imports any wire type — ViewModels map everything into
   `:app`-owned UiModels which keep their own `@Immutable`. `:together` therefore stays
   UI-framework-free (ADR-007 spirit).
4. **Visibility:** `TogetherPlaybackSync`, `TogetherGuestPlaybackPlanner`, `TogetherGuestOp`, and
   `TogetherOnlineHost.connectionFailureMessage` become
   `public` — they are consumed from `:app` `playback/` after the move (package stays
   `moe.rukamori.archivetune.together`, so no import in `:app` changes).
5. **Logging:** `TogetherClient` and `TogetherOnlineHost` call `timber.log.Timber` (an Android-only
   AAR). Both now take an injected `TogetherLog` (`d`/`w` with tag); `:app` passes
   `TimberTogetherLog`, `:desktop` passes its own logger, default `TogetherLog.NoOp` — so existing
   Android diagnostics are preserved verbatim.
6. **Monotonic clock:** `TogetherClient` (pong receive) and `TogetherServer` (pong reply) read
   `android.os.SystemClock.elapsedRealtime()` for RTT/offset math. Both now take an injected
   `elapsedRealtimeMs: () -> Long` defaulting to `DefaultElapsedRealtimeMs` (`System.nanoTime()/1e6`);
   `:app` passes `{ SystemClock.elapsedRealtime() }` at its three construction sites (two guests +
   LAN host) so Android behavior stays bit-identical, while every timestamp within one process keeps
   a single source — required by `TogetherClock` offset estimation.

## 6. Phases

| Phase | Content | Exit criterion |
| --- | --- | --- |
| **0** | This plan, ADR-015/016, TECHSTACK desktop section, docs index | ✅ Done — merged (`7647598b`) |
| **1** | Extract `:together` (move 12 files, break 4 seams, move test, `:app` depends on `:together`, update `MODULES.md`) | ✅ Done — `:together:test` green **and** `:app` compiles — zero behavioral change |
| **2** | `:desktop` skeleton + **online relay integration**: window, settings (server URL/token), create/resolve session, WS connect, room state, join/host lifecycle, **join-approval UI** | ✅ Done — desktop joined a session created by the Android app and mirrored live actions |
| **3–6** | *(superseded by ADR-017)* vlcj playback, CMP host mode, desktop UI completion, `jpackage` packaging — **shelved**; Phase 3 vlcj guest code kept uncommitted as fallback | — revisit only if the extension route fails |
| **T0** | Feasibility spikes: (a) CSP + relay + protocol from inside Spotify, (b) relay origin/auth acceptance, (c) track-identity bridge quality | ✅ Done 2026-12-07 — **3/3 green** (relay patch `83c00d5b` deployed; bridge 93% measured + `SpotifyPlaybackResolver` reuse) |
| **T1** | Extension **guest**: in-repo esbuild project (`spicetify/`), session resolve + WS join (`?token=`), room-state **apply loop** against the Spotify player (play/pause/seek, drift gate), YT→Spotify scorer-gate port + search, JSON conformance fixtures both directions, settings, **guest control** (play/pause + skip → `control_request`, echo/pending/gate guards mirroring Android) | Phone-hosted session audibly plays along in desktop Spotify, in sync — headline milestone; PC-side pause/skip reaches the host (E2E verified over the production relay) |
| **T2** | Extension **host**: session create UI, mirror Spotify's player state → `room_state` broadcast cadence, join approvals, moderation; Spotify's own queue is the room queue | ✅ Done 2026-12-08 — PC hosts; criterion verified E2E over the production relay with a scripted guest (36 checks: `room_state` field set + 500 ms cadence, guest play/pause/seek/skip applied with actor attribution, add placement at end and play-next, approval → admitted, decline → rejected, kick → out). **Phone joining a PC-hosted session still needs a device check** |
| **T3** | Polish: sync/drift indicator, reconnect UX, match cache (mirror of `SpotifyMatchEntity`), unresolved-track placeholder states, distribution (install script / marketplace) + user docs | Feature-complete MVP; §9 verification green |

## 7. Dependencies & Infrastructure

**Extension path (ADR-017, approved 2026-12-07):** no Gradle dependencies are added; `TECHSTACK.md` §2c
documents the JS stack in the same change as ADR-017.

| Component | Version | Purpose |
| --- | --- | --- |
| esbuild | 0.28.2 (pinned in `spicetify/package.json`) | Bundle the extension |
| `ws` (dev-only harness) | npm latest | Protocol conformance / live spike harness (never bundled) |
| Relay patch | `music-together-server@83c00d5b` (deployed) | `?token=` WS query auth + CORS reflection for browser clients |

**Shelved with `:desktop` (approved 2026-12-06, kept uncommitted):** `org.jetbrains.compose` 1.13.0,
`uk.co.caprica:vlcj` 4.12.1, `io.insert-koin:koin-*` 4.2.2 (TECHSTACK §2b).

Everything else (Ktor 3.5.1, kotlinx-serialization 1.11.0, coroutines 1.11.0, JUnit 4) reuses the
existing catalog — no version changes.

## 8. Risks

| Risk | Mitigation |
| --- | --- |
| Spotify client updates break the Spicetify API | Keep the T0 spike extension as a canary; wrap every `Spicetify.*` call in one adapter module; re-run the T0 harness after client updates |
| Protocol drift: JS re-implementation vs `:together` | JSON fixture conformance tests in both directions (T1 exit criterion; YUMA_RULES §5) |
| Spotify Premium effectively required for on-demand playback | Document as a host/guest requirement; without Premium the extension degrades to state-mirroring only |
| ToS grey area (third-party client modification) | Accepted risk documented in the theory doc §8; relay stays private + token-gated |
| Bearer token in the WS upgrade URL (`?token=`) | HTTPS-only relay; header auth still enforced for native clients; relay never logs query strings |
| YT→Spotify match failures (covers, rarities, region gaps) | Duration + version-conflict gates ported from `SpotifySearchScorer`; unresolved tracks become explicit placeholders — never silent desync (YUMA_RULES §1.2) |
| Relay availability: needs server address + `TOGETHER_BEARER_TOKEN` | Same `local.properties` key as the Android build; extension settings allow override |
| Shelved `:desktop` rots while the extension advances | Before any deletion decision at T3, re-run targeted `:desktop:test`; keep only if the extension route has fully proven out |

## 9. Verification (per YUMA_RULES §9)

- **Phases 1–2 (completed):** TARGETED — `:together:test` + smallest `:app` compile task, `:desktop:test`,
  plus a live E2E against the real relay with an Android host.
- **T1–T2:** TARGETED — `node:test` unit tests for the scorer port and the apply-loop state machine;
  JSON fixture conformance against `:together` wire models; live E2E reusing the Phase 2 harness pattern
  (Android host ↔ extension guest, then Spotify host ↔ Android guest).
- **T3:** release checklist + FULL Android tier before tagging, since the extension ships alongside the app.
- Physical-device checks are N/A for the desktop side; audio/sync quality is validated by listening on
  the target Windows machine (extension) and the phone (Android).
