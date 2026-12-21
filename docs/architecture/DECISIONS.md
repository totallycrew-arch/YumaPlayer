# Architectural Decision Records (ADRs)

This document records the major architectural, design, and technical decisions made for YumaPlayer. 
Each record captures the context, decision, rationale, and consequences of a key architectural choice.

---

## Index of Decisions

- **[ADR-001](#adr-001-material-3-expressive-ui-foundation)** — Material 3 Expressive as the UI Foundation
- **[ADR-002](#adr-002-hct-hue-chroma-tone-color-engine)** — HCT (Hue-Chroma-Tone) Color Engine for Dynamic Theming
- **[ADR-003](#adr-003-unidirectional-data-flow-udf--stateflow)** — Unidirectional Data Flow (UDF) & StateFlow
- **[ADR-004](#adr-004-androidx-media3-as-exclusive-playback-engine)** — AndroidX Media3 as Exclusive Playback Engine
- **[ADR-005](#adr-005-jetpack-compose-only)** — Jetpack Compose Only
- **[ADR-006](#adr-006-glass--translucency-effects-restricted-to-overlays)** — Glass & Translucency Effects Restricted to Overlays
- **[ADR-007](#adr-007-pure-kotlin-domain-layer)** — Pure Kotlin Domain Layer (Zero Android Framework Imports)
- **[ADR-008](#adr-008-multi-module-clean-architecture)** — Multi-Module Clean Architecture
- **[ADR-009](#adr-009-lossless-flac-streaming-playback)** — Lossless FLAC Streaming Playback
- **[ADR-010](#adr-010-120fps-gesture-kinematics--player-sheet-layer-architecture)** — 120fps Gesture Kinematics & Player Sheet Layer Architecture
- **[ADR-011](#adr-011-spotify-sync-architecture)** — Spotify Sync Architecture
- **[ADR-012](#adr-012-room-persistence-extracted-into-database-module)** — Room Persistence Extracted into `:database` Module
- **[ADR-013](#adr-013-dual-player-crossfade-engine)** — Dual-Player Crossfade Engine
- **[ADR-014](#adr-014-playback-monolith-decomposition--subsystem-coordinator-architecture)** — Playback Monolith Decomposition & Subsystem Coordinator Architecture
- **[ADR-015](#adr-015-youtube-video-subsystem)** — YouTube Video Subsystem (Dual-Player Video, Immersive Layer, OMV Priority & Half-Open Queue)
- **[ADR-016](#adr-016-compose-multiplatform-desktop-target--vlcj-playback)** — Compose Multiplatform Desktop Target & vlcj Playback
- **[ADR-017](#adr-017-together-protocol-extracted-into-together-module)** — Together Protocol Extracted into `:together` Module
- **[ADR-018](#adr-018-spicetify-extension-as-desktop-listen-along-vehicle)** — Spicetify Extension as Desktop Listen-Along Vehicle

---

## ADR-001: Material 3 Expressive UI Foundation

- **Status:** Accepted
- **Context:** Music players require distinct visual identity, high contrast legibility, and rich motion while maintaining standard Android accessibility.
- **Decision:** Adopt Material 3 Expressive principles as the foundation for Yuma Design System (YDS 2.3). Customize shapes (squircled corners, custom radii), elevation, and expressive motion curves.
- **Consequences:**
  - *Positive:* Unique music-centric aesthetic, smooth spring animations, unified design tokens.
  - *Negative:* Most UI components should be built through Yuma UI Kit wrappers rather than consuming raw Material 3 components directly.

---

## ADR-002: HCT (Hue-Chroma-Tone) Color Engine

- **Status:** Accepted
- **Context:** Album art covers vary dramatically in color palette. RGB/HSL tinting often results in muddy UI colors or poor contrast against text.
- **Decision:** Use Google's HCT (Hue, Chroma, Tone) color model to dynamically extract dominant album colors and map them to YDS surface tokens designed to maintain accessible contrast ratios.
- **Consequences:**
  - *Positive:* Perceptually accurate color extraction, automatic high-contrast light/dark surfaces.
  - *Negative:* Requires CPU-bound palette extraction (must run off the Main thread on background dispatchers).

---

## ADR-003: Unidirectional Data Flow (UDF) & StateFlow

- **Status:** Accepted
- **Context:** Complex UI state (loading, error, queue updates, lyrics sync) can easily lead to state desynchronization and race conditions if mutated from multiple sources.
- **Decision:** Enforce UDF across all screens. ViewModels expose a single immutable `StateFlow<UiState>` and process incoming user actions via sealed intent interfaces (`UiIntent`).
- **Consequences:**
  - *Positive:* Single source of truth, predictable state transitions, seamless UI testability.
  - *Negative:* Requires creating explicit intent classes and state wrappers for every screen flow.

---

## ADR-004: AndroidX Media3 as Exclusive Playback Engine

- **Status:** Accepted
- **Context:** Background audio playback must support system media controls, notification actions, Android Auto, lockscreen controls, and ExoPlayer customization.
- **Decision:** Build playback infrastructure strictly around AndroidX Media3 (`MediaSessionService`, `ExoPlayer`, `MediaController`).
- **Consequences:**
  - *Positive:* Seamless system integrations, official Media3 cache data source support, decoupled UI from playback lifecycle.
  - *Negative:* Inter-process communication complexity between UI `MediaController` and background `MediaSession`.

---

## ADR-005: Jetpack Compose Only

- **Status:** Accepted
- **Context:** XML layout inflation adds view hierarchy overhead and complex state synchronization code.
- **Decision:** YumaPlayer UI is declarative Jetpack Compose. XML-based UI layouts are not used for new development.
- **Consequences:**
  - *Positive:* Concise layout code, reactive UI state binding, shared YDS design token system.
  - *Negative:* `AndroidView` interop is strictly restricted to specialized surface engines (e.g., video canvas playback).

---

## ADR-006: Glass & Translucency Effects Restricted to Overlays

- **Status:** Accepted
- **Context:** Overusing glassmorphism (translucency + background blur) causes high GPU render latency and poor text legibility on low-end devices.
- **Decision:** Glass effects are strictly restricted to Overlay surfaces (mini-player bar, bottom sheets, dialogs, floating headers). Main content backgrounds must use solid YDS surface tones.
- **Consequences:**
  - *Positive:* Preserves GPU performance, guarantees text legibility on main screens.
  - *Negative:* Limits design freedom for main content areas.

---

## ADR-007: Pure Kotlin Domain Layer

- **Status:** Accepted
- **Context:** Coupling business logic to Android framework APIs makes unit testing slow and breaks multiplatform / modular architecture potential.
- **Decision:** Domain code (colocated `:app` domain packages plus shared `:core` contracts) must remain pure Kotlin with zero imports from `android.*` packages.
- **Consequences:**
  - *Positive:* Fast JVM unit testing (no Robolectric needed), clean separation of concerns.
  - *Negative:* Android Context utilities must be wrapped in domain interfaces implemented in `:app` (or `:database` / `:core:innertube` where applicable).

---

## ADR-008: Multi-Module Clean Architecture

- **Status:** Accepted
- **Context:** A monolithic application module leads to slow build times, tight coupling, and uncontrolled dependencies.
- **Decision:** Split YumaPlayer into isolated Gradle modules (SSoT: `settings.gradle.kts` and `MODULES.md` — currently 22 modules: `:app`, `:designsystem`, `:database`, `:core`, `:core:innertube`, `:core:audio-dsp`, `:lyrics:*` ×6, `:canvas`, `:spotifycore`, `:shazamkit`, `:lastfm`, `:flaccore`, `:addons`, `:moriextractor`, `:morideobfuscator`, `:morideobfuscator-quickjs`, `:cipher-api`) with inward dependency rules toward domain core.
- **Consequences:**
  - *Positive:* Parallel Gradle builds, strict feature isolation, modular provider system.
  - *Negative:* Requires managing build logic across multiple module definitions.

---

## ADR-009: Lossless FLAC Streaming Playback

- **Status:** Accepted
- **Context:** Lossless (FLAC) playback relied on a fixed quality tier and silent fallback to YouTube whenever lossless resolution exceeded a 2.5s timeout. Qobuz API clients were configured at DI time with placeholder token values, so direct lossless sources could not work out of the box.
- **Decision:**
  - Add `PlaybackSource` (`YT_MUSIC` / `FLAC`) and `FlacQuality` (CD / HI_RES / MAX) enums in `constants/`. The lossless resolver chain is invoked only when the selected source is `FLAC`; `EnableLosslessKey` mirrors `source == FLAC`.
  - Hybrid token handling: Qobuz API clients receive `() -> String` token providers that read the current DataStore setting lazily at call time, returns empty string when setting empty (qbdlx disabled until user provides token). No blocking DataStore read happens in the DI graph.
  - Cache resolved stream URLs in `StreamUrlCache` (256 entries) inside `MusicService` and raise the lossless resolve timeout from 2500 ms to 10000 ms so the FLAC chain succeeds instead of silently falling back to YouTube.
  - Player settings expose user-selectable source/quality and the lossless-only fields (memory, folder, tokens) are shown only when `FLAC` is active; the FLAC folder picker persists the granted URI permission via `takePersistableUriPermission`.
  - FLAC downloads are enqueued as unique WorkManager jobs (`flac_download_<songId>`, `ExistingWorkPolicy.KEEP`); the URL is resolved inside `FlacDownloadWorker.doWork()` through `FlacDownloaderEntryPoint`, with HTTP headers/timeouts and `sanitizeFileName` applied via `SafDirectoryManager`.
- **Consequences:**
  - *Positive:* Lossless streaming works with public proxies (squid/kennyy) without filling in credentials; user-provided tokens take priority over built-in defaults; previously-cached URLs are reused without a new HTTP resolve until their expiry minus a safety margin.
  - *Negative:* Direct Qobuz provider (qbdlx) still requires real tokens to function.

---

## ADR-010: 120fps Gesture Kinematics & Player Sheet Layer Architecture

- **Status:** Accepted
- **Context:** The player bottom sheets (Lyrics & Queue) require buttery-smooth 120fps physics-driven gestures. Common Compose pitfalls (reading animation fractions during composition, subscribing `BackHandler` to continuous floating-point thresholds, forcing continuous `CompositingStrategy.Offscreen` during gestures, and embedding content inside custom layout shift modifiers) introduce frame drops, composition thrashing, and GPU memory bandwidth bottlenecks.
- **Decision:**
  1. **Strict Draw-Phase Reading (Zero Composition Overhead):** Continuous animation fractions (`queueFraction.value`, `lyricsFraction.value`, `fractionProvider()`) must NEVER be read in the body of Composable functions. All fractional values must be observed exclusively inside Draw-phase blocks (`graphicsLayer { ... }` or `drawWithContent { ... }`), keeping the Composition tree completely static during gestures.
  2. **Discrete BackHandler Binding:** Do not bind `BackHandler` to continuous thresholds (`fraction > 0.05f`) or place separate dynamic `BackHandler` instances inside child screens (`QueueScreen`, `LyricsColumn`). Back handling must be anchored centrally in `UnifiedPlayerSheetV2` using discrete boolean flags (`isQueueVisible`, `isLyricsVisible`).
  3. **Adaptive CompositingStrategy on Lazy Lists:** Continuous `CompositingStrategy.Offscreen` allocates and renders to an offscreen GPU FBO every frame, which throttles mobile GPUs during gestures. During active swipe movement (`fraction < 0.99f`), lists must use `CompositingStrategy.Auto`. `CompositingStrategy.Offscreen` is engaged strictly when the layer is statically resting in fully-opened state (`fraction >= 0.99f`) to apply top/bottom edge fade masks.
  4. **Isolated MatchParentSize Background Underlays:** Trimming lateral borders via negative layout translation (`layout { placeRelative(-borderPx, 0) }`) must be performed inside a dedicated underlay `Box(Modifier.matchParentSize().sheetBackground())`. Content composables (`QueueScreen`, `LyricsColumn`) render as siblings on top with standard `Modifier.fillMaxSize()`, ensuring clean, undistorted touch and layout coordinates.
  5. **Agent Freeze Policy:** Automated agents are strictly prohibited from refactoring or modifying swipe physics, gesture handlers, or sheet layers (`UnifiedPlayerSheetV2`, `UnifiedPlayerSheetLayers`, `QueueScreen`, `LyricsColumn`) unless explicitly ordered by the user with exact specifications.
  6. **FullPlayer Measured Controls Motion & Compaction (Stage 1):** Queue sheet geometry and swipe physics remain unaltered ($Q(q) = C + (1 - q)(H - C)$, $Q_{\text{peek}} = C + 0.55(H - C)$). Choreography is isolated strictly within `FullPlayer` and `FullPlayerControlsGroup`: main controls are measured untransformed ($M_0, B_0$), transport child contracts the seekbar-to-transport gap by $d = (\text{measuredGap} - \text{SectionSpacing})$ toward 12dp, and compacted bounds $B_c = B_0 - d$ are lifted by $\Delta_{\text{peek}} = \min(0, Q_{\text{peek}} - g - B_c)$ above Queue Peek ($g = 16\text{dp}$ `PlayerControlsVerticalGap`). If available height is insufficient ($M_0 + \Delta_{\text{peek}} < T$, deficit $> 0$), invalid lift under toolbar is halted and contract failure is explicitly logged with full dimensions. Transforms execute strictly in Draw phase ($p \cdot \Delta_{\text{peek}}$ and $-p \cdot d$) freezing at $q \ge 0.45$. Like button fades separately ($1 - p$) with input omitted at Peek. BottomBar fades in first phase ($1 - p$) with input omitted when invisible, preserving layout slot. Cover card scales to safe-content width $W$ from real square artwork bounds $A$ with top under toolbar, and after Peek moves until full scaled card bottom is outside visible root top at Expanded.
- **Consequences:**
  - *Positive:* Rock-solid 120fps gesture fluidity with 0ms startup delay, zero layout re-computations during drag, and optimal GPU resource utilization.
  - *Negative:* Layer composition and background trimming require strict structural discipline.

---

## ADR-011: Spotify Sync Architecture

- **Status:** Accepted
- **Context:** Liking, unliking, or adding songs to library in YumaPlayer can optionally mirror into the user's Spotify account when tracks originate from or link to Spotify. Synchronous requests, blocking WorkManager overhead, repeated single-item network calls (N+1 queries), and unguarded sync calls can degrade UI responsiveness or trigger rate limits.
- **Decision:**
  1. **Fire-and-Forget IO Scope:** Use an asynchronous, non-blocking coroutine scope `CoroutineScope(SupervisorJob() + Dispatchers.IO)` in `SpotifySync`. Network sync runs completely decoupled from local database writes, never blocking Room transactions, UI threads, or requiring heavy WorkManager jobs.
  2. **Thread-Safe Session Renewal with Double-Checked Locking:** Token management in `SpotifySync.refreshToken` executes inside `tokenMutex.withLock` with a double-check pattern. Before initiating network token requests, the method re-verifies whether another concurrent coroutine has already refreshed `SpotifyAccessTokenKey` and `SpotifyAccessTokenExpiresAtKey`.
  3. **Batched Library Mutations (Elimination of N+1):** Multi-item operations in `syncLikeForSongs` group tracks by `liked` status and send batched requests (`Spotify.addToLibrary(chunk)` / `Spotify.removeFromLibrary(chunk)`) in chunks of up to 50 Spotify URIs per call.
  4. **Strict Isolation by Preference Toggle & Auth Guard:** All sync operations are guarded by `SpotifySyncLikesKey` (default `false`) configured in `AccountSettings.kt`. If the user has disabled the toggle or is not authenticated to Spotify, operations terminate early with zero network traffic.
  5. **Centralized Invocation Pipeline:** Direct calls to `SpotifySync` from UI components or `MusicService` are prohibited. All like/library synchronizations must route centrally through `SyncUtils.likeSong(song)` and `SyncUtils.likeSongs(songs)`.
- **Consequences:**
  - *Positive:* Instant local UI feedback, zero UI thread blocking, optimal network throughput with chunked batching, and full user control over background Spotify synchronization.
  - *Negative:* Spotify library state reflects changes asynchronously with minor eventual-consistency delay.

---

## ADR-012: Room Persistence Extracted into `:database` Module

- **Status:** Accepted
- **Context:** The Room persistence layer (`MusicDatabase`, entity files under `db/entities/`, universal migration machinery) lived inside `:app` next to UI and playback code, coupling the user library to the composition root's build and lifecycle.
- **Decision:** Extract persistence into a dedicated `:database` Android library module (`namespace re.muwmix.yuma.database`, KSP schema snapshots under `database/schemas/`; current `CURRENT_VERSION = 39` in `MusicDatabase.kt`). `:app` consumes it as a library dependency; entities and migrations evolve behind the module boundary.
- **Consequences:**
  - *Positive:* Library storage builds and versions independently of UI/playback; schema snapshots are pinned per Room version via KSP.
  - *Negative:* `fallbackToDestructiveMigration` and `UniversalMigration` reconciliation now span a module boundary, so schema mistakes surface as cross-module migration failures (see `LEGACY_WARNING.md` §B2).

---

## ADR-013: Dual-Player Crossfade Engine

- **Status:** Accepted
- **Context:** Single-player crossfade mechanisms in ExoPlayer face inherent limitations including track transition stutter, buffer starvation, seeking race conditions, and inability to decode two streams concurrently. Seamless overlap transitions require two distinct player pipelines without breaking MediaSession continuity, PlayerConnection contracts, or audio focus.
- **Decision:**
  1. **Dual Engine Roles (`MASTER` / `STANDBY`):** Introduce `DualPlayerRoleHolder` managing `MASTER` and `STANDBY` player roles. The master player maintains active `MediaSession` integration and UI bindings, while the standby player pre-warms the next media item at zero volume (`volume = 0f`, `pauseAtEndOfMediaItems = true`).
  2. **Equal-Power Volume Ramping:** Execute smooth volume transitions between outgoing and incoming players using calculated ramps, maintaining acoustic power consistency without distortion or clipping.
  3. **Atomic Handoff & Role Swap:** At the handoff boundary, verify buffer readiness via `canHandoffWithoutRebuffer` and `awaitPrimaryCrossfadeHandoffReady`. Handoff state atomically, swap roles (`dualPlayerRoleHolder.swap()`), and release the secondary player (`releaseSecondaryCrossfadePlayer()`) without session re-instantiation.
  4. **Contract Isolation & Legacy Fallback:** Maintain the exact public API surface of `PlayerConnection`. Crossfade durations `<= 0L` safely route through `shouldUseLegacyPath`, bypassing dual-engine allocation.
- **Consequences:**
  - *Positive:* Perfectly smooth, gapless crossfade transitions with zero audio artifacts, uninterrupted MediaSession lifetime, and complete UI contract preservation.
  - *Negative:* Temporary dual-decoder memory and CPU overhead during active crossfade ramp intervals.

---

## ADR-014: Playback Monolith Decomposition & Subsystem Coordinator Architecture

- **Status:** Accepted
- **Context:** The playback subsystem accumulated significant technical debt over time. `MusicService.kt` (2415+ lines), `MusicServicePlayback.kt` (625+ lines), `MusicServiceIntegrations.kt` (794+ lines), and `PlaybackQueueManager.kt` (546+ lines) operated as multi-responsibility monoliths where Android Service lifecycle, player engines, URL/disk caches, audio effects, Discord RPC, playback history, queue mutation, and Together sessions were tightly entangled via shared `internal var` state on `MusicService`. Extension dumps (`fun MusicService.doSomething()`) created risk of recursion bugs (e.g. member vs extension shadowing) and prevented parallel module compilation.
- **Decision:**
  1. **Coordinator-Holder Architecture for `MusicService`:** Decompose `MusicService` into a thin lifecycle coordinator delegating to four dedicated domain-isolated holders:
     - `playback/audio/ServiceAudioPolicyHolder`: Owns audio focus, noisy handling, audio device routing, device mute recovery, volume ramping, normalization, and EQ effects session.
     - `playback/engine/PlayerEngineHolder`: Owns ExoPlayer instances, Cast wrapper, audio decks, DJ filters, network OkHttp clients, URL/content length caches, and load control/renderers factories.
     - `playback/session/ServiceSessionHolder`: Owns `MediaLibrarySession`, `MusicBinder`, notification provider, and foreground service management.
     - `playback/host/ServiceConfigCollector`: Owns DataStore preference subscriptions, metadata state flows, and Together room/session state.
  2. **Specialist Resolvers for Playback:** Decompose `MusicServicePlayback` into single-responsibility resolution components:
     - `DiskCacheDataSpecProbe`: Cache probing and content length inspection.
     - `MemoryPlaybackUrlPolicy`: In-memory URL caching and DataSpec building.
     - `FlacPlaybackResolver`: FLAC/lossless stream resolution and format persistence.
     - `YtPlaybackResolver`: YouTube Music player response resolution, retries, and error mapping.
     - `PlaybackFormatPersist`: Audio format entity construction, normalization, and cache storage.
     - `ArchiveTuneExtractorSpec`: Standalone stream extraction pipeline.
     - `PlaybackSpecSupport`: Pure token extraction, URL formatting, and network error classification.
  3. **Lifecycle-Isolated Integrations:**
     - Discord RPC moved into `playback/discord/` (`DiscordHoldController`, `DiscordPresenceApplier`, `DiscordSyncOrchestrator`).
     - Playback history moved into `playback/history/` (`PlaybackHistoryStore`, `PlaybackHistoryTracker`).
  4. **Queue Orchestration & Mutation Decoupling:**
     - `QueuePlayOrchestrator`: Owns timeline initialization, preload, status resolution, shuffling, and auto-load continuation.
     - `QueueMutationCommands`: Encapsulates explicit mutations (`clearQueue`, `stopAndClearPlayback`, host track insertions).
     - `TogetherGuestCoordinator`: Stateless Together guest gating logic.
  5. **Extension-Dump Ban:** Forbid untyped extension dumps of the form `fun MusicService.doSomething()`. Subsystems must be interfaced classes or holders with explicit dependency graphs and one-way downward dependencies.
- **Consequences:**
  - *Positive:* Strict SRP compliance, isolation of mutable state into explicit owners, elimination of recursion risks, clear boundaries between service lifecycle and playback engine, significantly reduced cognitive load.
  - *Negative:* Increased file count under `playback/`, requiring disciplined usage of holder interfaces.

---

## ADR-015: YouTube Video Subsystem

- **Status:** Accepted
- **Context:** Playing Official Music Videos (OMVs) synchronized with high-bitrate audio playback (YouTube Music or FLAC) requires a dedicated video decoder pipeline that does not interrupt `MusicService` audio decks, supports both cover-slot and full-bleed immersive video modes, arbitrates cleanly against Canvas artwork loops, and coordinates with half-open queue/lyrics sheets and live glass backdrops.
- **Decision:**
  1. **Dual-Player Video Synchronization:** Isolate video decoding in `YouTubeVideoSession` / `YouTubeVideoSessions` (independent muted `ExoPlayer` on a dedicated `YouTubeVideo` `HandlerThread`), driven by `DriveYouTubeVideo` to track the active audio position, playback rate, and `CounterpartPositionMap` offsets without touching `MusicService` audio decks or `MediaSession`.
  2. **Immersive Video Layer & Live Backdrop:** Render full-bleed video in `ImmersiveVideoLayer` (and cover-slot video in `VideoCoverOverlay`) via `YouTubeVideoSurface`, sharing `VideoFrameSampler` + fused `analyzeVideoFrame` for letterbox crop stabilization and live ambient backdrop colors, and publishing frames to `LocalCanvasGlassState` (`PlayerCoverGlow`) with mandatory `discard()` on dispose.
  3. **OMV Priority Over Canvas:** `TrackVideoResolver` (`rememberResolvedTrackVideo` / `LocalResolvedTrackVideo`) resolves OMV counterparts via `MusicVideoResolver` + `MusicVideoMatcher` with a 500ms track-switch debounce. When `ResolvedTrackVideo.hasCandidate` is true, YouTube video takes priority over Canvas artwork loops.
  4. **Half-Open Queue & Overlay Integration:** `VideoCoverOverlay` and `ImmersiveVideoLayer` observe `queueFractionProvider` and `lyricsFractionProvider` in the draw/derived layer—hiding or pausing the cover/immersive video surface under full-screen lyrics or queue sheets while keeping the surface mounted (`keepAliveForLiveBackdrop`) when live backdrop or blur background is active on the expanded player.
- **Consequences:**
  - *Positive:* Lossless/HQ audio remains uninterrupted during video switches, hardware `MediaCodec` overlap is bounded by `YouTubeVideoSessions`, and video ambient/glass effects integrate cleanly with YDS player sheets.
  - *Negative:* Concurrent audio + video decoding increases memory and decoder pressure during rapid track skipping, requiring strict session linger/eviction rules.

---

## ADR-016: Compose Multiplatform Desktop Target & vlcj Playback

- **Status:** Accepted (2026-12-06)
- **Context:** YumaPlayer is Android-only. A desktop companion is wanted for Music Together online-relay listen-along (host playlists from the PC, or listen along to a session from the PC). A web version is not viable: browser CORS blocks direct YouTube/Spotify stream resolution and no browser equivalent of the playback pipeline exists. The desktop must reuse the existing pure-JVM networking/protocol modules without forking them.
- **Decision:**
  1. Add a Windows-first **`:desktop`** module built with **Compose Multiplatform** (Kotlin/JVM, `org.jetbrains.compose` 1.13.0), in the same repository; the Android app remains untouched behaviorally.
  2. Playback on desktop uses **vlcj 4.12.1** (VLC backend) behind a desktop player-engine abstraction. ADR-004 (Media3 exclusive engine) remains in force for Android only; Media3 is not used on desktop.
  3. Desktop DI uses **Koin 4.2.2**; Android keeps Hilt. Desktop settings persist to a properties file; no Room/Hilt/WorkManager on desktop.
  4. Scope is **online relay only** initially; LAN sessions (embedded `TogetherServer`) are deferred but their code moves with the shared protocol module.
- **Consequences:**
  - *Positive:* Reuses ~all protocol, InnerTube, Spotify, and FLAC JVM code; single repository; no CORS/-proxy infrastructure.
  - *Negative:* Two UI stacks to maintain (Jetpack Compose Android vs. Compose Multiplatform desktop); vlcj requires a VLC 3.x runtime; desktop cannot share `MusicService`/queue orchestration and needs its own sync layer.

---

## ADR-017: Together Protocol Extracted into `:together` Module

- **Status:** Accepted (2026-12-06)
- **Context:** The Music Together implementation lives in `:app` (`together/` package, 15 files). Twelve of those files are pure Kotlin (Ktor + kotlinx-serialization + coroutines); only `MusicTogetherRepository`, `MusicTogetherUseCases`, and `MusicTogetherViewModel` touch Android APIs (Hilt, `Context`, `DataStore`, `MusicService`). A desktop client must reuse this protocol code verbatim — duplicating it would violate `YUMA_RULES.md` §1 (No Duplicate Implementations) and risk protocol drift between platforms.
- **Decision:**
  1. Extract the 12 pure files into a new pure-JVM module **`:together`**, keeping the protocol package `re.muwmix.yuma.together` so `:app` imports stay stable.
  2. Break the remaining Android seams: `TogetherOnlineEndpoint` reads/writes through a `TogetherOnlineConfigStore` interface (DataStore-backed implementation stays in `:app`; the build-time bearer token becomes an explicit parameter); `TogetherOnlineHost` receives an injected `onError` reporter instead of `utils.reportException`; Timber logging in `TogetherClient`/`TogetherOnlineHost` is replaced by an injected `TogetherLog` (`:app` wires `TimberTogetherLog`, preserving current diagnostics); and the two `SystemClock.elapsedRealtime()` reads become an injected `elapsedRealtimeMs: () -> Long` clock (JVM `System.nanoTime` default; `:app` passes `SystemClock` at its construction sites so Android behavior is unchanged).
  3. Strip `@Immutable` from wire models in `:together` — no Composable consumes them directly (`:app` ViewModels map to UiModels that keep their own `@Immutable`).
  4. Widen `TogetherPlaybackSync`, `TogetherGuestPlaybackPlanner`, `TogetherGuestOp`, and `TogetherOnlineHost.connectionFailureMessage` from `internal` to `public` (consumed cross-module from `:app` `playback/`).
  5. The three Android-coupled files remain in `:app`.
- **Consequences:**
  - *Positive:* One protocol implementation shared by Android and desktop; endpoint logic unit-testable without Android; `:together` testable headless.
  - *Negative:* Split package across `:app` and `:together` (legal on the JVM classpath, but R8 keep rules must stay package-scoped); `:app` gains one more module dependency; cross-module API surface of the protocol package widens.

---

## ADR-018: Spicetify Extension as Desktop Listen-Along Vehicle

- **Status:** Accepted (2026-12-07)
- **Context:** Phase 3 of `DESKTOP_LISTEN_ALONG_PLAN.md` (vlcj guest playback in the `:desktop` Compose Multiplatform app) was in progress when `CROSS_PLATFORM_LISTEN_TOGETHER_THEORY.md` proposed driving the desktop side of Music Together from a Spicetify extension inside desktop Spotify instead of a standalone app. Per that doc's T0 plan, feasibility spikes were run before any pivot (2026-12-07) — all green:
  1. **Transport:** Spotify's CSP lets an extension reach the relay (`fetch` no-cors OK); the relay accepts the extension's origin; Spotify's `CosmosAsync` pipe reaches external origins as a backup channel; localhost is reachable (companion-daemon fallback remains viable).
  2. **Protocol:** a browser `WebSocket` cannot send `Authorization` headers, so the relay gained **additive** `?token=` query auth on the WS upgrade plus CORS reflection for REST (GitHub `music-together-server` commit `83c00d5b`, deployed; native clients keep header auth). The extension completes `client_hello → server_welcome` end-to-end and plain unauthenticated upgrades are still rejected (401).
  3. **Track identity:** Odesli's public API is dead (all `api.song.link`/`song.link/oembed` routes 404), so identity resolves as **metadata + native search**: measured 93% (43/46) confirmed matches with naive scoring against a real user playlist (VTuber/HOYO-MiX + major-label mix), and the phone side already ships production-grade resolution (`SpotifyPlaybackResolver` + `SpotifySearchScorer`, unit-tested) for the opposite direction.
- **Decision:**
  1. The desktop listen-along vehicle becomes a **Spicetify extension** — plain JavaScript, esbuild-bundled, in-repo under `spicetify/` — speaking the existing relay protocol directly. Both roles: **guest** first (T1), then **host** (T2).
  2. **Track identity travels as honest metadata plus platform ids; the listener resolves natively.** PC-host→phone-guest reuses `SpotifyPlaybackResolver` unchanged (adapter only). Phone-host→PC-guest ports the scorer's gates (title/duration/version-conflict logic, a small pure subset of `SpotifySearchScorer`) to JS and searches Spotify through the client's own APIs. No Odesli or any other mapping service. The wire id form is host-specific (bare Spotify id from the extension, `spotify:<id>` from Android), so guest-side matching is canonical (`TogetherTrackIds`) and an Android guest maps Spotify wire ids onto its local placeholder form before playback.
  3. The extension never owns a music UI: as host it mirrors Spotify's own player state (Spotify's UI *is* the controls); as guest it applies incoming play/pause/seek to the Spotify player.
  4. ADR-016's `:desktop` module is **shelved as a fallback/reference** — its Phase 3 vlcj guest code is archived on the `archive/desktop-vlcj` branch and the CMP-era plan in `DESKTOP_CMP_PLAN_ARCHIVE.md` — while ADR-016 and ADR-017 remain valid for the shared `:together` module, which stays the protocol specification.
  5. Wire-format parity between the JS re-implementation and `:together` is enforced by JSON fixture conformance tests in both directions.
- **Consequences:**
  - *Positive:* Zero standalone UI to build or maintain; Spotify's catalog, playback engine, auth, and controls come for free; the hardest resolution direction is already solved and tested in-repo; all three T0 risks retired with live evidence.
  - *Negative:* The protocol is re-implemented in JS (drift risk → fixture tests); Spicetify breaks on Spotify client updates; meaningful on-demand playback effectively requires Spotify Premium; extension/Spotify ToS grey area (theory doc §8); the `:desktop` CMP app is archived (plan record + `archive/desktop-vlcj` branch) now that the extension has proven out both roles.

