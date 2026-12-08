# Archived Plan — `:desktop` CMP Listen-Along (Phases 0–6)

**Status:** Shelved 2026-12-07 by **ADR-017** — the desktop listen-along vehicle is the
Spicetify extension (`spicetify/`). This file preserves the Compose Multiplatform era of the
plan (Phases 0–6) as record. The living plan is
[`DESKTOP_LISTEN_ALONG_PLAN.md`](./DESKTOP_LISTEN_ALONG_PLAN.md) (T0–T3, extension only).

**Why shelved:** the T0 feasibility spikes proved the extension route end-to-end (Spotify CSP
allows the relay, the protocol completes `client_hello → server_welcome` from inside Spotify,
and track identity bridges at 93% measured), while the CMP route required a full player shell
(vlcj engine, CMP host mode, `jpackage` packaging) to reach the same place. Phases 0–2 remain
valid, committed work (`7647598b`); the `:together` extraction (Phase 1) is permanent and
unaffected — Android still depends on it.

**Phase 3 vlcj guest code** (previously kept uncommitted) is preserved on the
`archive/desktop-vlcj` branch: `desktop/.../playback/` (DesktopStreamResolver,
GuestPlaybackCoordinator, GuestPlaybackPlanner, VlcPlaybackEngine), `PlaybackStatusCard.kt`,
and the `vlcj` entries in `desktop/build.gradle.kts` / `gradle/libs.versions.toml`.

---

## Original phases

| Phase | Content | Exit criterion | Status |
| --- | --- | --- | --- |
| **0** | This plan, ADR-015/016, TECHSTACK desktop section, docs index | Merged | ✅ Done (`7647598b`) |
| **1** | Extract `:together` (move 12 files, break 4 seams, move test, `:app` depends on `:together`, update `MODULES.md`) | `:together:test` green **and** `:app` compiles — zero behavioral change | ✅ Done |
| **2** | `:desktop` skeleton + online relay integration: window, settings (server URL/token), create/resolve session, WS connect, room state, join/host lifecycle, join-approval UI | Desktop joins a session created by the Android app and mirrors live actions | ✅ Done — verified against a live relay |
| **3** | vlcj playback guest: stream resolution, playback planner/coordinator, engine wiring | Desktop audio plays along with the host | ⛔ Shelved — code on `archive/desktop-vlcj` |
| **4** | CMP host mode | Desktop can host | ⛔ Shelved — superseded by extension T2 |
| **5** | Desktop UI completion | Feature parity with plan scope | ⛔ Shelved |
| **6** | `jpackage` packaging | Distributable installer | ⛔ Shelved |

## Shelved dependencies (TECHSTACK §2b)

Approved 2026-12-06 for `:desktop`, kept in the catalog but unused by the extension route:

| Library | Version | Purpose (shelved) |
| --- | --- | --- |
| `org.jetbrains.compose` | 1.13.0 | Desktop UI |
| `uk.co.caprica:vlcj` | 4.12.1 | VLC playback engine |
| `io.insert-koin:koin-*` | 4.2.2 | Desktop DI |

## Porting map (executed in Phase 1)

The de-Androidizing move of the 15 files in `app/.../together/` into `:together` — completed
with zero behavioral change, tests moved and green:

| File | Destination | Work required |
| --- | --- | --- |
| `TogetherJson.kt` | `:together` | none (pure) |
| `TogetherLink.kt` | `:together` | none (pure) |
| `TogetherModels.kt` | `:together` | strip `@Immutable` |
| `TogetherMessages.kt` | `:together` | strip `@Immutable` |
| `TogetherClock.kt` | `:together` | strip `@Immutable`; hosts `DefaultElapsedRealtimeMs` |
| `TogetherGuestPlaybackPlanner.kt` | `:together` | `internal` → `public` (used by `:app` queue gating) |
| `TogetherPlaybackSync.kt` | `:together` | `internal` → `public` (used by `:app` service coordinators) |
| `TogetherClient.kt` | `:together` | strip `@Immutable`; add `TogetherLog` + elapsed-clock seams |
| `TogetherOnlineApi.kt` | `:together` | none (pure Ktor) |
| `TogetherOnlineHost.kt` | `:together` | strip `@Immutable`; inject error reporter + log; `connectionFailureMessage` → public |
| `TogetherOnlineEndpoint.kt` | `:together` | replace DataStore/`BuildConfig` with config-store interface |
| `TogetherServer.kt` | `:together` | inject elapsed-realtime clock; kept for later LAN enablement |
| `MusicTogetherRepository.kt` | stays in `:app` | Android/DataStore/`MusicService`-coupled |
| `MusicTogetherUseCases.kt` | stays in `:app` | references `MusicService` |
| `MusicTogetherViewModel.kt` | stays in `:app` | Hilt/`Context`/`@StringRes`-coupled |

Test `TogetherOnlineEndpointTest` moved to `:together`, rewritten against a fake config store
(same assertions; no behavior change). Phase 2 added `TogetherOnlineErrors.kt`
(`classifyOnlineError` + `TogetherOnlineErrorKind`) — 11 tests in `TogetherOnlineErrorsTest`.

## Seams broken (de-Androidizing) — all completed

1. **Config store:** `TogetherOnlineEndpoint` reads DataStore keys / `BuildConfig` today;
   extracted `TogetherOnlineConfigStore` interface — `:app` adapts DataStore, `:desktop`
   reads a properties file. Default bearer token became an explicit `defaultBearerToken`
   parameter (`:app` passes `BuildConfig.TOGETHER_BEARER_TOKEN`).
2. **Error reporting:** `TogetherOnlineHost` took an injected `onError: (Throwable) -> Unit`
   (`:app` passes `::reportException`).
3. **`@Immutable`:** stripped from all wire models/states in `:together` — no Composable in
   `:app/ui` imports a wire type; `:together` stays UI-framework-free.
4. **Visibility:** `TogetherPlaybackSync`, `TogetherGuestPlaybackPlanner`, `TogetherGuestOp`,
   `TogetherOnlineHost.connectionFailureMessage` became `public` (package unchanged).
5. **Logging:** `TogetherClient` / `TogetherOnlineHost` take an injected `TogetherLog`
   (`:app` passes `TimberTogetherLog`, default `TogetherLog.NoOp`).
6. **Monotonic clock:** `TogetherClient` (pong receive) and `TogetherServer` (pong reply) take
   injected `elapsedRealtimeMs: () -> Long` defaulting to `System.nanoTime()/1e6`; `:app`
   passes `{ SystemClock.elapsedRealtime() }` at its three construction sites.

## Verification record

- **Phases 1–2:** TARGETED — `:together:test` + smallest `:app` compile task, `:desktop:test`,
  plus a live E2E against the real relay with an Android host (desktop joined an
  Android-created session and mirrored host play/pause/track-switch actions live).
