/*
 * YumaPlayer (2026) | Modified work by MuwMix
 * ArchiveTune (2026) | Original work by © Rukamori
 * GPL-3.0 License | Contributors: see git history
 */

package moe.rukamori.archivetune.desktop.session

import kotlinx.coroutines.CoroutineExceptionHandler
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancelAndJoin
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.launch
import moe.rukamori.archivetune.desktop.config.DesktopTogetherConfigStore
import moe.rukamori.archivetune.together.TogetherClient
import moe.rukamori.archivetune.together.TogetherClock
import moe.rukamori.archivetune.together.TogetherLog
import moe.rukamori.archivetune.together.TogetherOnlineHost
import moe.rukamori.archivetune.together.TogetherRoomSettings
import moe.rukamori.archivetune.together.TogetherRoomState
import moe.rukamori.archivetune.together.TogetherSessionState
import moe.rukamori.archivetune.together.classifyOnlineError
import java.util.concurrent.ConcurrentHashMap

/**
 * Relay-socket phase of the current session. Phase 5 of the desktop plan replaces
 * this with the full sync-quality indicator (drift, reconnect details).
 */
sealed interface RelayConnection {
    /** No session (or just torn down). */
    data object None : RelayConnection

    /** Setting up over REST, handshaking, or an established socket — everything non-retrying. */
    data object Busy : RelayConnection

    /** The host socket is down; [attempt] is the number of failed/ended attempts so far. */
    data class Retrying(val attempt: Int) : RelayConnection
}

/**
 * Owns the desktop online-relay lifecycle: create/resolve session, WebSocket
 * connect/reconnect, room-state broadcast (host) and application (guest), heartbeat
 * clock sync, and teardown. All state leaves through StateFlows for Compose.
 *
 * The protocol itself lives in `:together`; this class is the platform glue that
 * `:app`'s MusicService equivalent provides for Android — mirroring its flows
 * (see `MusicServiceTogether.kt`) minus playback, which arrives in Phase 3.
 *
 * SRP split (YUMA_RULES §1.1): this file owns entry points, state, and teardown;
 * `RelaySetup.kt` owns the setup sequences, `RelayLoops.kt` the transport loops,
 * `RelayEventHandlers.kt` the protocol-event semantics.
 */
class RelaySessionController(
    internal val config: DesktopTogetherConfigStore,
    internal val log: TogetherLog,
) {
    internal val scope =
        CoroutineScope(
            SupervisorJob() +
                Dispatchers.Default +
                CoroutineExceptionHandler { _, t ->
                    log.w("TogetherDebug", "relay controller coroutine failed", t)
                },
        )

    private val _sessionState = MutableStateFlow<TogetherSessionState>(TogetherSessionState.Idle)
    val sessionState: StateFlow<TogetherSessionState> = _sessionState.asStateFlow()

    private val _roomState = MutableStateFlow<TogetherRoomState?>(null)
    val roomState: StateFlow<TogetherRoomState?> = _roomState.asStateFlow()

    private val _connection = MutableStateFlow<RelayConnection>(RelayConnection.None)
    val connection: StateFlow<RelayConnection> = _connection.asStateFlow()

    private val _notice = MutableStateFlow<String?>(null)
    val notice: StateFlow<String?> = _notice.asStateFlow()

    // Protocol lifecycle — internal so RelaySetup/RelayLoops/RelayEventHandlers
    // (same module) can drive it.
    internal var client: TogetherClient? = null
    internal var onlineHost: TogetherOnlineHost? = null
    internal var clock: TogetherClock? = null
    internal var currentSessionId: String? = null
    internal var selfParticipantId: String? = null
    internal var authorityParticipantId: String = HostParticipantId
    internal var guestLastAppliedSentAtMs = 0L
    internal var guestLastRevision: Long = -1L
    internal var guestLastHostId: String = ""
    internal var guestLastSentAtServerMs: Long = 0L
    internal var hostOffline: Boolean = false
    internal var hostRevisionTracker: moe.rukamori.archivetune.together.TogetherHostRevisionTracker? = null
    internal var guestDisplayName: String = DefaultGuestName
    internal val participantNames = ConcurrentHashMap<String, String>()

    internal var generation = 0
    internal var connectJob: Job? = null
    internal var broadcastJob: Job? = null
    internal var heartbeatJob: Job? = null
    internal var eventsJob: Job? = null
    internal var roomStateJob: Job? = null

    // --- Entry points (fire-and-forget; follow results via the StateFlows) ---

    fun hostSession(
        displayName: String,
        settings: TogetherRoomSettings,
    ) {
        val gen = ++generation
        scope.launch {
            _sessionState.value = TogetherSessionState.Idle
            stopInternal()
            _connection.value = RelayConnection.Busy
            val hostName = displayName.trim().ifBlank { DefaultHostName }
            runCatching { runHostSession(gen, hostName, settings) }
                .getOrElse { t ->
                    log.w("TogetherDebug", "host session setup failed", t)
                    if (gen == generation) fail(RelayMessages.errorKind(classifyOnlineError(t)))
                }
        }
    }

    fun joinSession(
        rawCode: String,
        displayName: String,
    ) {
        val gen = ++generation
        scope.launch {
            val code = rawCode.trim()
            if (code.isEmpty()) {
                fail(RelayMessages.EnterCode)
                return@launch
            }
            _sessionState.value = TogetherSessionState.JoiningOnline(code)
            stopInternal()
            _connection.value = RelayConnection.Busy
            guestDisplayName = displayName.trim().ifBlank { DefaultGuestName }
            runCatching { runGuestSession(gen, code, guestDisplayName) }
                .getOrElse { t ->
                    log.w("TogetherDebug", "join session setup failed", t)
                    if (gen == generation) fail(RelayMessages.errorKind(classifyOnlineError(t)))
                }
        }
    }

    fun leaveSession() {
        ++generation
        scope.launch {
            _sessionState.value = TogetherSessionState.Idle
            stopInternal()
        }
    }

    fun dismissError() {
        if (_sessionState.value is TogetherSessionState.Error) {
            _sessionState.value = TogetherSessionState.Idle
        }
    }

    fun clearNotice() {
        _notice.value = null
    }

    /** Host-only: updates local settings; the broadcast loop pushes them within one tick. */
    suspend fun updateRoomSettings(newSettings: TogetherRoomSettings) {
        val host = onlineHost ?: return
        host.updateSettings(newSettings)
        _roomState.value = _roomState.value?.copy(settings = newSettings)
        val current = _sessionState.value
        if (current is TogetherSessionState.HostingOnline) {
            _sessionState.value = current.copy(settings = newSettings)
        }
    }

    /** Host-only: approves or denies a pending joiner (server relays the decision). */
    suspend fun approveParticipant(
        participantId: String,
        approved: Boolean,
    ) {
        onlineHost?.approveParticipant(participantId, approved)
    }

    // --- State helpers used by RelaySetup/RelayLoops/RelayEventHandlers ---

    internal fun fail(message: String) {
        _sessionState.value = TogetherSessionState.Error(message = message, recoverable = true)
    }

    internal fun setNotice(message: String) {
        _notice.value = message
    }

    internal fun setConnection(value: RelayConnection) {
        _connection.value = value
    }

    internal fun applyRoomState(state: TogetherRoomState) {
        _roomState.value = state
    }

    internal fun roomStateValue(): TogetherRoomState? = _roomState.value

    internal fun sessionState(): TogetherSessionState = _sessionState.value

    internal fun setSessionState(state: TogetherSessionState) {
        _sessionState.value = state
    }

    internal suspend fun stopInternal() {
        connectJob?.cancelAndJoin()
        connectJob = null
        broadcastJob?.cancelAndJoin()
        broadcastJob = null
        heartbeatJob?.cancelAndJoin()
        heartbeatJob = null
        eventsJob?.cancelAndJoin()
        eventsJob = null
        roomStateJob?.cancelAndJoin()
        roomStateJob = null

        clock = null
        hostRevisionTracker = null
        guestLastAppliedSentAtMs = 0L
        guestLastRevision = -1L
        guestLastHostId = ""
        guestLastSentAtServerMs = 0L
        hostOffline = false
        selfParticipantId = null
        currentSessionId = null
        participantNames.clear()

        val activeClient = client
        client = null
        activeClient?.leave()

        val activeHost = onlineHost
        onlineHost = null
        activeHost?.leave()

        _roomState.value = null
        _connection.value = RelayConnection.None
    }

    companion object {
        /**
         * Host participant id used in room state — mirrors Android's
         * `ServiceConfigCollector.togetherHostId` so both platforms agree on the
         * canonical value the relay expects.
         */
        const val HostParticipantId = "host"

        internal const val DefaultHostName = "YumaPlayer"
        internal const val DefaultGuestName = "Guest"
        internal const val HeartbeatIntervalMs = 2_000L
        internal const val InitialRetryDelayMs = 1_000L
        internal const val MaxRetryDelayMs = 30_000L
    }
}
