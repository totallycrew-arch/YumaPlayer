# YumaPlayer Desktop — Online Relay Listen-Along Plan

**Status:** Approved for implementation (2026-12-06). Phase 1 (`:together` extraction) completed 2026-12-06.
Phase 2 (`:desktop` skeleton + online relay integration) completed 2026-12-07 — targeted verification green
(`:desktop:test`, `:together:test`, `:app` compile/test-compile) **and** end-to-end verified against a live
relay: desktop joined an Android-created session and mirrored host play/pause/track-switch actions live.
**Scope:** Online relay only (Music Together over a relay server). LAN sessions are **deferred** — the
shared code still moves so LAN can be enabled later with no porting.
**Related:** ADR-015, ADR-016, `TOGETHER_SELF_HOSTING.md`, `YUMA_RULES.md`, `TECHSTACK.md`.

---

## 1. Goal

A Windows-first desktop app (Kotlin/JVM, Compose Multiplatform) that integrates with YumaPlayer's
existing **Music Together online relay**:

- **Guest:** join a session by code, receive room state over WebSocket, play the current track locally
  in sync with the host (listen along).
- **Host:** create an online session, select playlists to play, broadcast authoritative room state,
  approve/kick participants.

Out of scope for this plan: LAN sessions (embedded `TogetherServer`), full player parity (library
browse, lyrics, downloads, DSP/Automix), macOS/Linux packaging.

## 2. Locked Decisions

| Concern | Decision |
| --- | --- |
| Vehicle | Same repo, new `:desktop` module (Compose Multiplatform, Kotlin/JVM, Windows-first) |
| Protocol code | New pure-JVM `:together` module extracted from `:app` (ADR-016) — no duplication |
| Playback | vlcj (VLC backend) — Media3 has no desktop equivalent (ADR-004 stays Android-only) |
| DI | Koin (desktop only; Android keeps Hilt) |
| Connection mode | Online relay only for now; LAN deferred |
| Android app | Untouched behaviorally; `:app` keeps working via the `:together` dependency |

## 3. Target Architecture

```
 :desktop (Compose UI, Koin, vlcj engine, sync layer)
    │
    ├──▶ :together        (NEW — wire protocol, REST/WS clients, endpoint resolution, LAN server code)
    │ ▲
    │      └── :app depends on :together too (same package → zero import churn)
    │
    ├──▶ :core:innertube  (YouTube Music stream resolution — pure JVM, as-is)
    ├──▶ :spotifycore     (Spotify playlist metadata for host mode — pure JVM, as-is)
    └──▶ :flaccore        (lossless streams — pure JVM, as-is, later phase)
```

`:together` depends only on Ktor, kotlinx-serialization, and coroutines (all already approved in
`libs.versions.toml`). No Android, no Compose, no DataStore.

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
| **0** | This plan, ADR-015/016, TECHSTACK desktop section, docs index | Docs merged |
| **1** | Extract `:together` (move 12 files, break 4 seams, move test, `:app` depends on `:together`, update `MODULES.md`) | `:together:test` green **and** `:app` compiles — zero behavioral change |
| **2** | `:desktop` skeleton + **online relay integration**: window, settings (server URL/token), create/resolve session, WS connect, room state, join/host lifecycle, **join-approval UI** (approve/deny pending guests + settings toggles — deliberately pulled forward from Phase 4 because the relay protocol already supports it) | Desktop joins a session created by the Android app and displays live room state |
| **3** | vlcj playback engine + stream resolution (`:core:innertube`) + guest sync (drift correction via shared `TogetherPlaybackSync`) | PC audibly plays along in sync with the host — headline milestone |
| **4** | Host mode: playlist selection (`:core:innertube` + `:spotifycore`), broadcast cadence, join approvals, moderation | Phone can join and listen along to a desktop-hosted session |
| **5** | UI completion: sync-quality indicator (drift ms, reconnect), participant list, desktop theming, media keys | Feature-complete MVP |
| **6** | Packaging: `jpackage` MSI via Compose `nativeDistributions`, bundled JRE + libvlc detection, release CI | Installable Windows build |

## 7. New Dependencies (approved 2026-12-06)

| Component | Version | Purpose |
| --- | --- | --- |
| `org.jetbrains.compose` (Gradle plugin) | 1.13.0 | Compose Multiplatform desktop UI |
| `uk.co.caprica:vlcj` | 4.12.1 (stable) | VLC playback bindings (requires VLC 3.x runtime) |
| `io.insert-koin:koin-core` / `koin-compose` | 4.2.2 (stable) | Desktop DI |

`TECHSTACK.md` gains a Desktop section in the same change that first applies these (TECHSTACK §4.5).
Everything else (Ktor 3.5.1, kotlinx-serialization 1.11.0, coroutines 1.11.0, JUnit 4) reuses the
existing catalog — no version changes.

## 8. Risks

| Risk | Mitigation |
| --- | --- |
| Compose Multiplatform 1.13.0 vs Kotlin 2.4.0 compatibility | Verify at Phase 2 start; fallback to CMP 1.12.2; any Kotlin bump requires explicit approval (TECHSTACK §4.3) |
| vlcj needs a VLC 3.x installation | Document requirement; Phase 6 bundles/detects libvlc |
| Relay availability: needs server address + `TOGETHER_BEARER_TOKEN` | Same `local.properties` key as the Android build; settings UI allows override; endpoint discovery shared from `:together` |
| Guest sync drift (vlcj seek latency vs Media3) | Phase 3 tuning loop with visible drift metric (also a UI feature in Phase 5) |
| Unresolvable guest tracks (removed/private videos) | Explicit "can't play this track" state — never silent desync (YUMA_RULES §1.2) |
| Split package (`:app` + `:together` share `…archivetune.together`) | Legal on JVM classpath; verify R8 keep rules are package-scoped during Phase 1 |
| Flavor source sets (`gms`/`foss`) referencing together code | Grep both source sets in Phase 1 before moving |

## 9. Verification (per YUMA_RULES §9)

- **Phase 1:** TARGETED — `:together:test` + smallest `:app` compile task; endpoint assertions must
  pass unchanged (rewritten only against a fake store).
- **Phase 2–5:** TARGETED per feature (module compile + relevant test classes only).
- **Phase 6:** FULL tier before any release artifact.
- Physical-device checks are N/A for desktop; audio/sync quality is validated by listening on the
  target Windows machine.
