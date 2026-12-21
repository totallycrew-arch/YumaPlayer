/*
 * YumaPlayer (2026) | Modified work by MuwMix
 * ArchiveTune (2026) | Original work by © Rukamori
 * GPL-3.0 License | Contributors: see git history
 */

package moe.rukamori.archivetune.desktop.session

import kotlinx.coroutines.launch
import moe.rukamori.archivetune.desktop.config.DesktopSecrets
import moe.rukamori.archivetune.together.DefaultElapsedRealtimeMs
import moe.rukamori.archivetune.together.TogetherClient
import moe.rukamori.archivetune.together.TogetherClock
import moe.rukamori.archivetune.together.TogetherOnlineApi
import moe.rukamori.archivetune.together.TogetherOnlineEndpoint
import moe.rukamori.archivetune.together.TogetherOnlineHost
import moe.rukamori.archivetune.together.TogetherRoomSettings
import moe.rukamori.archivetune.together.TogetherSessionState
import moe.rukamori.archivetune.together.classifyOnlineError

/**
 * Host/guest setup sequences for [RelaySessionController]. Split out for size
 * (SRP: the controller owns entry points, transport loops, and teardown; this file
 * owns the REST create/resolve → socket wiring sequence); both live in the same
 * module and share the controller's internal state.
 *
 * Semantics mirror the Android flows in `MusicServiceTogether.kt`
 * (`startTogetherOnlineHost` / `joinTogetherOnline`).
 */
internal suspend fun RelaySessionController.runHostSession(
    gen: Int,
    hostName: String,
    settings: TogetherRoomSettings,
) {
    val baseUrl =
        TogetherOnlineEndpoint.baseUrlOrNull(config)
            ?: return fail(RelayMessages.NotConfigured)
    if (gen != generation) return
    val token =
        TogetherOnlineEndpoint.bearerTokenOrNull(config, DesktopSecrets.defaultBearerToken())
            ?: return fail(RelayMessages.TokenMissing)
    if (gen != generation) return

    val api = TogetherOnlineApi(baseUrl = baseUrl, bearerToken = token)
    val created =
        runCatching { api.createSession(hostDisplayName = hostName, settings = settings) }
            .getOrElse { t -> return fail(RelayMessages.errorKind(classifyOnlineError(t))) }
    if (gen != generation) return
    val clientId = config.getOrCreateClientId()
    if (gen != generation) return

    val host =
        TogetherOnlineHost(
            externalScope = scope,
            sessionId = created.sessionId,
            sessionKey = created.hostKey,
            hostId = RelaySessionController.HostParticipantId,
            hostDisplayName = hostName,
            initialSettings = created.settings,
            clientId = clientId,
            bearerToken = token,
            log = log,
            onError = { t -> log.w("TogetherDebug", "online host error", t) },
        )
    host.onEvent = { event -> scope.launch { handleHostEvent(event, host) } }

    onlineHost = host
    currentSessionId = created.sessionId
    authorityParticipantId = RelaySessionController.HostParticipantId
    participantNames.clear()
    setSessionState(
        TogetherSessionState.HostingOnline(
            sessionId = created.sessionId,
            code = created.code,
            settings = created.settings,
            roomState = null,
        ),
    )

    val wsUrl =
        TogetherOnlineEndpoint.onlineWebSocketUrlOrNull(rawWsUrl = created.wsUrl, baseUrl = baseUrl)
    if (wsUrl == null) {
        fail(RelayMessages.InvalidServerUrl)
        stopInternal()
        return
    }

    startConnectLoop(host, wsUrl)
    startBroadcastLoop(host, created.sessionId)
}

internal suspend fun RelaySessionController.runGuestSession(
    gen: Int,
    code: String,
    name: String,
) {
    val baseUrl =
        TogetherOnlineEndpoint.baseUrlOrNull(config)
            ?: return fail(RelayMessages.NotConfigured)
    if (gen != generation) return
    val token =
        TogetherOnlineEndpoint.bearerTokenOrNull(config, DesktopSecrets.defaultBearerToken())
            ?: return fail(RelayMessages.TokenMissing)
    if (gen != generation) return

    val api = TogetherOnlineApi(baseUrl = baseUrl, bearerToken = token)
    val resolved =
        runCatching { api.resolveCode(code) }
            .getOrElse { t -> return fail(RelayMessages.errorKind(classifyOnlineError(t))) }
    if (gen != generation) return
    val clientId = config.getOrCreateClientId()
    if (gen != generation) return

    // Default elapsed-realtime clock: every timestamp this process emits or compares
    // comes from System.nanoTime (TogetherClock contract); cross-device offsets are
    // corrected empirically via HeartbeatPong.
    val c = TogetherClient(scope, clientId = clientId, bearerToken = token, log = log)
    client = c
    clock = TogetherClock()
    currentSessionId = resolved.sessionId
    selfParticipantId = null
    guestLastAppliedSentAtMs = 0L
    guestLastRevision = -1L
    guestLastHostId = ""
    guestLastSentAtServerMs = 0L
    hostOffline = false

    roomStateJob?.cancel()
    roomStateJob =
        scope.launch {
            // Conflated latest-wins state flow: stale frames never queue up.
            c.roomState.collect { state -> if (state != null) handleGuestRoomState(state) }
        }

    eventsJob?.cancel()
    eventsJob =
        scope.launch {
            c.events.collect { event -> handleGuestEvent(event, c) }
        }

    val wsUrl =
        TogetherOnlineEndpoint.onlineWebSocketUrlOrNull(rawWsUrl = resolved.wsUrl, baseUrl = baseUrl)
    if (wsUrl == null) {
        fail(RelayMessages.InvalidServerUrl)
        stopInternal()
        return
    }
    c.connect(
        wsUrl = wsUrl,
        sessionId = resolved.sessionId,
        sessionKey = resolved.guestKey,
        displayName = name,
    )
}
