/*
 * YumaPlayer (2026) | Modified work by MuwMix
 * ArchiveTune (2026) | Original work by © Rukamori
 * GPL-3.0 License | Contributors: see git history
 */

package moe.rukamori.archivetune.together

import io.ktor.client.HttpClient
import io.ktor.client.plugins.websocket.WebSockets
import io.ktor.client.plugins.websocket.webSocket
import io.ktor.client.request.header
import io.ktor.websocket.CloseReason
import io.ktor.websocket.Frame
import io.ktor.websocket.WebSocketSession
import io.ktor.websocket.close
import io.ktor.websocket.readText
import io.ktor.websocket.send
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineExceptionHandler
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancelAndJoin
import kotlinx.coroutines.channels.ClosedReceiveChannelException
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableSharedFlow
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.asSharedFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.launch
import java.util.UUID
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicLong

sealed interface TogetherClientEvent {
    data class Welcome(
        val welcome: ServerWelcome,
    ) : TogetherClientEvent

    data class JoinDecision(
        val decision: moe.rukamori.archivetune.together.JoinDecision,
    ) : TogetherClientEvent

    data class HostTransferred(
        val transfer: moe.rukamori.archivetune.together.HostTransferred,
    ) : TogetherClientEvent

    data class ControlRequested(
        val request: ControlRequest,
    ) : TogetherClientEvent

    data class AddTrackRequested(
        val request: AddTrackRequest,
    ) : TogetherClientEvent

    data class ServerIssue(
        val message: String,
        val code: String? = null,
    ) : TogetherClientEvent

    data class Error(
        val message: String,
        val throwable: Throwable? = null,
    ) : TogetherClientEvent

    data class HeartbeatPong(
        val pong: moe.rukamori.archivetune.together.HeartbeatPong,
        val receivedAtElapsedRealtimeMs: Long,
    ) : TogetherClientEvent

    data class HostOffline(
        val graceMs: Long,
    ) : TogetherClientEvent

    data object HostOnline : TogetherClientEvent

    /** Socket dropped; the client is reconnecting inside its 150 s grace window. */
    data class Reconnecting(
        val attempt: Int,
        val graceDeadlineElapsedMs: Long,
    ) : TogetherClientEvent

    /** Terminal: reconnect grace expired or the client gave up. */
    data object Disconnected : TogetherClientEvent
}

sealed class TogetherClientState {
    data object Idle : TogetherClientState()

    data class Connecting(
        val joinInfo: TogetherJoinInfo,
    ) : TogetherClientState()

    data class Connected(
        val session: TogetherJoinInfo,
    ) : TogetherClientState()

    data class ConnectingRemote(
        val wsUrl: String,
        val sessionId: String,
    ) : TogetherClientState()

    data class ConnectedRemote(
        val wsUrl: String,
        val sessionId: String,
    ) : TogetherClientState()
}

class TogetherClient(
    private val externalScope: CoroutineScope,
    clientId: String = UUID.randomUUID().toString(),
    private val bearerToken: String? = null,
    private val log: TogetherLog = TogetherLog.NoOp,
    private val elapsedRealtimeMs: () -> Long = DefaultElapsedRealtimeMs,
) {
    private var client: HttpClient? = null

    private fun getOrCreateClient(): HttpClient =
        client ?: TogetherHttpClients.newKtorClient(
            okHttpConfigure = {
                connectTimeout(15, TimeUnit.SECONDS)
                readTimeout(30, TimeUnit.SECONDS)
                writeTimeout(15, TimeUnit.SECONDS)
                pingInterval(25, TimeUnit.SECONDS)
                retryOnConnectionFailure(true)
            },
        ) {
            install(WebSockets) {
                pingIntervalMillis = 25_000
            }
        }.also { client = it }

    private val scope =
        CoroutineScope(
            externalScope.coroutineContext +
                SupervisorJob() +
                CoroutineExceptionHandler { _, throwable ->
                    // YUMA_RULES §1.2: never let a together socket failure reach the
                    // default uncaught-exception handler (it would kill the process).
                    log.w("Together", "together client coroutine failed", throwable)
                },
        )

    private val _state = MutableStateFlow<TogetherClientState>(TogetherClientState.Idle)
    val state = _state.asStateFlow()

    private val _events = MutableSharedFlow<TogetherClientEvent>(extraBufferCapacity = 64)
    val events = _events.asSharedFlow()

    /**
     * Latest received room state, conflated by design: a slow guest loop only
     * ever observes the newest snapshot instead of replaying a backlog of
     * stale frames when the host link recovers.
     */
    private val _roomState = MutableStateFlow<TogetherRoomState?>(null)
    val roomState = _roomState.asStateFlow()

    private var session: WebSocketSession? = null
    private var sessionJob: Job? = null
    private val generation = AtomicLong(0L)
    @Volatile
    private var activeSessionId: String? = null
    private var selfParticipantId: String? = null
    private val clientId = clientId.trim().ifBlank { UUID.randomUUID().toString() }.take(64)
    private val normalizedBearerToken: String? = bearerToken?.trim()?.takeIf { it.isNotBlank() }

    fun connect(
        joinInfo: TogetherJoinInfo,
        displayName: String,
    ) {
        val wsUrl = joinInfo.toWebSocketUrl()
        val urls = listOfNotNull(wsUrl, alternateWebSocketSchemeOrNull(wsUrl)).distinct()
        val hello =
            ClientHello(
                protocolVersion = TogetherProtocolVersion,
                sessionId = joinInfo.sessionId,
                sessionKey = joinInfo.sessionKey,
                clientId = clientId,
                displayName = displayName.trim(),
            )
        startSession(
            urls = urls,
            sessionId = joinInfo.sessionId,
            hello = hello,
            connectingState = { TogetherClientState.Connecting(joinInfo) },
            connectedState = { TogetherClientState.Connected(joinInfo) },
        )
    }

    fun connect(
        wsUrl: String,
        sessionId: String,
        sessionKey: String,
        displayName: String,
    ) {
        val trimmed = wsUrl.trim()
        val urls = listOfNotNull(trimmed, alternateWebSocketSchemeOrNull(trimmed)).distinct()
        val hello =
            ClientHello(
                protocolVersion = TogetherProtocolVersion,
                sessionId = sessionId,
                sessionKey = sessionKey,
                clientId = clientId,
                displayName = displayName.trim().ifBlank { "Guest" },
            )
        startSession(
            urls = urls,
            sessionId = sessionId,
            hello = hello,
            connectingState = { TogetherClientState.ConnectingRemote(wsUrl = wsUrl, sessionId = sessionId) },
            connectedState = { url -> TogetherClientState.ConnectedRemote(wsUrl = url, sessionId = sessionId) },
        )
    }

    private fun startSession(
        urls: List<String>,
        sessionId: String,
        hello: ClientHello,
        connectingState: () -> TogetherClientState,
        connectedState: (String) -> TogetherClientState,
    ) {
        val gen = generation.incrementAndGet()
        activeSessionId = sessionId
        selfParticipantId = null
        _roomState.value = null
        sessionJob?.cancel()
        _state.value = connectingState()
        val helloText = TogetherJson.json.encodeToString(TogetherMessage.serializer(), hello)
        sessionJob =
            scope.launch {
                var everConnected = false
                var graceDeadlineMs = 0L
                var retryDelayMs = InitialReconnectDelayMs
                var attempt = 0
                var lastError: Throwable? = null
                while (generation.get() == gen) {
                    var connected = false
                    var terminal = false
                    var connectedAtMs = 0L
                    var candidateIndex = 0
                    val candidates =
                        urls.ifEmpty {
                            listOf("")
                        }
                    while (candidateIndex < candidates.size && generation.get() == gen) {
                        val candidate = candidates[candidateIndex++]
                        var socketError: Throwable? = null
                        try {
                            getOrCreateClient().webSocket(
                                urlString = candidate,
                                request = {
                                    normalizedBearerToken?.let { header("Authorization", "Bearer $it") }
                                },
                            ) {
                                if (generation.get() != gen) return@webSocket
                                session = this
                                selfParticipantId = null
                                connected = true
                                connectedAtMs = elapsedRealtimeMs()
                                _state.value = connectedState(candidate)
                                send(helloText)
                                terminal = runLoop(this, sessionId, gen)
                            }
                        } catch (t: CancellationException) {
                            throw t
                        } catch (t: Throwable) {
                            socketError = t
                            lastError = t
                        }
                        closeSessionSocket()
                        if (connected) break
                        if (socketError != null) {
                            log.w("TogetherDebug", "client connect attempt failed for $candidate", socketError)
                        }
                    }
                    if (generation.get() != gen) return@launch
                    if (terminal) break

                    val now = elapsedRealtimeMs()
                    if (connected) {
                        everConnected = true
                        attempt = 0
                        retryDelayMs = InitialReconnectDelayMs
                        val ranMs = now - connectedAtMs
                        // Refresh the grace window only after an established
                        // session, so a relay that accepts then closes cannot
                        // keep a guest retrying forever.
                        if (graceDeadlineMs == 0L || ranMs >= MinEstablishedSessionMs) {
                            graceDeadlineMs = now + TogetherPlaybackSync.ReconnectGraceMs
                        }
                    } else if (!everConnected && graceDeadlineMs == 0L) {
                        log.w("TogetherDebug", "client connect failed for all candidates", lastError)
                        _events.tryEmit(TogetherClientEvent.Error(connectionFailureMessage(lastError), lastError))
                        break
                    }
                    if (graceDeadlineMs == 0L) {
                        graceDeadlineMs = now + TogetherPlaybackSync.ReconnectGraceMs
                    }
                    val remaining = graceDeadlineMs - elapsedRealtimeMs()
                    if (remaining <= 0L) {
                        log.w("TogetherDebug", "client reconnect grace expired")
                        _events.tryEmit(TogetherClientEvent.Disconnected)
                        break
                    }
                    _events.tryEmit(TogetherClientEvent.Reconnecting(attempt = ++attempt, graceDeadlineElapsedMs = graceDeadlineMs))
                    delay(retryDelayMs.coerceAtMost(remaining.coerceAtLeast(1L)))
                    retryDelayMs = (retryDelayMs * 2L).coerceAtMost(MaxReconnectDelayMs)
                }
                if (generation.get() == gen) {
                    closeSessionSocket()
                    selfParticipantId = null
                    _state.value = TogetherClientState.Idle
                }
            }
    }

    private fun alternateWebSocketSchemeOrNull(url: String): String? {
        val trimmed = url.trim()
        return when {
            trimmed.startsWith("ws://") -> "wss://${trimmed.removePrefix("ws://")}"
            trimmed.startsWith("wss://") -> "ws://${trimmed.removePrefix("wss://")}"
            else -> null
        }
    }

    private fun connectionFailureMessage(t: Throwable?): String {
        val root = generateSequence(t) { it.cause }.lastOrNull()
        val raw = root?.message?.trim().orEmpty()
        val reason =
            when (root) {
                is java.net.UnknownHostException -> {
                    "Server not found"
                }

                is java.net.ConnectException -> {
                    "Connection refused"
                }

                is java.net.SocketTimeoutException -> {
                    "Connection timed out"
                }

                is javax.net.ssl.SSLHandshakeException -> {
                    "Secure connection failed"
                }

                is IllegalArgumentException -> {
                    if (raw.contains("ws", ignoreCase = true) &&
                        raw.contains("scheme", ignoreCase = true)
                    ) {
                        "Invalid server websocket URL"
                    } else {
                        null
                    }
                }

                else -> {
                    null
                }
            }

        val detail = reason ?: raw.takeIf { it.isNotBlank() }
        return if (detail == null) "Connection failed" else "Connection failed: $detail"
    }

    private suspend fun closeSessionSocket() {
        val current = session
        session = null
        runCatching { current?.close(CloseReason(CloseReason.Codes.NORMAL, "Disconnect")) }
    }

    /** Sends client_leave (best effort) and tears the connection down. */
    suspend fun leave() {
        val sessionId = activeSessionId
        val participantId = selfParticipantId
        val socket = session
        if (sessionId != null && participantId != null && socket != null) {
            runCatching {
                socket.send(
                    TogetherJson.json.encodeToString(
                        TogetherMessage.serializer(),
                        ClientLeave(sessionId = sessionId, participantId = participantId),
                    ),
                )
            }
        }
        disconnect()
    }

    suspend fun disconnect() {
        generation.incrementAndGet()
        sessionJob?.cancelAndJoin()
        sessionJob = null
        closeSessionSocket()
        selfParticipantId = null
        _roomState.value = null
        _state.value = TogetherClientState.Idle
    }

    /**
     * Sends [build]'s frame on the socket.
     *
     * Ktor's okhttp engine closes its outgoing channel with the original socket failure, so once the
     * connection dies every subsequent `send` rethrows that failure (e.g. the `EOFException` raised
     * while reading a frame header). These launches run on a supervisor scope with no handler of
     * their own, so an unguarded `send` would otherwise reach the process-wide uncaught exception
     * handler and take the app down. A dead socket is already reported through [runLoop]; here it is
     * only logged.
     */
    private fun sendMessage(build: () -> String) {
        scope.launch {
            val target = session ?: return@launch
            try {
                target.send(build())
            } catch (t: CancellationException) {
                throw t
            } catch (t: Throwable) {
                log.w("Together", "failed to send together message", t)
            }
        }
    }

    fun requestControl(
        sessionId: String,
        action: ControlAction,
    ) {
        val pid = selfParticipantId ?: return
        sendMessage {
            TogetherJson.json.encodeToString(
                TogetherMessage.serializer(),
                ControlRequest(sessionId = sessionId, participantId = pid, action = action),
            )
        }
    }

    fun requestAddTrack(
        sessionId: String,
        track: TogetherTrack,
        mode: AddTrackMode,
    ) {
        val pid = selfParticipantId ?: return
        sendMessage {
            TogetherJson.json.encodeToString(
                TogetherMessage.serializer(),
                AddTrackRequest(sessionId = sessionId, participantId = pid, track = track, mode = mode),
            )
        }
    }

    fun sendRoomState(state: TogetherRoomState) {
        sendMessage {
            TogetherJson.json.encodeToString(
                TogetherMessage.serializer(),
                RoomStateMessage(state),
            )
        }
    }

    fun transferHostOwnership(
        sessionId: String,
        participantId: String,
    ) {
        sendMessage {
            TogetherJson.json.encodeToString(
                TogetherMessage.serializer(),
                HostTransfer(sessionId = sessionId, participantId = participantId),
            )
        }
    }

    fun sendHeartbeat(
        sessionId: String,
        pingId: Long,
        clientElapsedRealtimeMs: Long,
    ) {
        sendMessage {
            TogetherJson.json.encodeToString(
                TogetherMessage.serializer(),
                HeartbeatPing(
                    sessionId = sessionId,
                    pingId = pingId,
                    clientElapsedRealtimeMs = clientElapsedRealtimeMs,
                ),
            )
        }
    }

    private suspend fun runLoop(
        socket: WebSocketSession,
        sessionId: String,
        gen: Long,
    ): Boolean {
        var terminal = false
        try {
            while (generation.get() == gen) {
                val frame =
                    try {
                        socket.incoming.receive()
                    } catch (_: ClosedReceiveChannelException) {
                        break
                    }

                val text = (frame as? Frame.Text)?.readText() ?: continue
                val message =
                    runCatching { TogetherJson.json.decodeFromString(TogetherMessage.serializer(), text) }
                        .getOrElse {
                            _events.tryEmit(TogetherClientEvent.Error("Failed to decode message", it))
                            continue
                        }

                when (message) {
                    is ServerWelcome -> {
                        if (message.sessionId == sessionId) {
                            selfParticipantId = message.participantId
                            _events.tryEmit(TogetherClientEvent.Welcome(message))
                        }
                    }

                    is RoomStateMessage -> {
                        if (message.state.sessionId == sessionId) {
                            _roomState.value = message.state
                        } else {
                            log.d("TogetherDebug", "client recv room_state DROPPED: ${message.state.sessionId} != $sessionId")
                        }
                    }

                    is moe.rukamori.archivetune.together.JoinDecision -> {
                        if (message.sessionId == sessionId && message.participantId == selfParticipantId) {
                            _events.tryEmit(TogetherClientEvent.JoinDecision(message))
                        }
                    }

                    is moe.rukamori.archivetune.together.HostTransferred -> {
                        if (message.sessionId == sessionId) {
                            _events.tryEmit(TogetherClientEvent.HostTransferred(message))
                        }
                    }

                    is KickParticipant -> {
                        if (message.sessionId == sessionId && message.participantId == selfParticipantId) {
                            val detail =
                                message.reason
                                    ?.trim()
                                    .orEmpty()
                                    .ifBlank { "Kicked" }
                            _events.tryEmit(TogetherClientEvent.Error(detail, null))
                            terminal = true
                            break
                        }
                    }

                    is BanParticipant -> {
                        if (message.sessionId == sessionId && message.participantId == selfParticipantId) {
                            val detail =
                                message.reason
                                    ?.trim()
                                    .orEmpty()
                                    .ifBlank { "Banned" }
                            _events.tryEmit(TogetherClientEvent.Error(detail, null))
                            terminal = true
                            break
                        }
                    }

                    is HeartbeatPong -> {
                        if (message.sessionId == sessionId) {
                            _events.tryEmit(
                                TogetherClientEvent.HeartbeatPong(
                                    pong = message,
                                    receivedAtElapsedRealtimeMs = elapsedRealtimeMs(),
                                ),
                            )
                        }
                    }

                    is HostOffline -> {
                        if (message.sessionId == sessionId) {
                            _events.tryEmit(TogetherClientEvent.HostOffline(message.graceMs))
                        }
                    }

                    is HostOnline -> {
                        if (message.sessionId == sessionId) {
                            _events.tryEmit(TogetherClientEvent.HostOnline)
                        }
                    }

                    is ControlRequest -> {
                        if (message.sessionId == sessionId) {
                            _events.tryEmit(TogetherClientEvent.ControlRequested(message))
                        }
                    }

                    is AddTrackRequest -> {
                        if (message.sessionId == sessionId) {
                            _events.tryEmit(TogetherClientEvent.AddTrackRequested(message))
                        }
                    }

                    is ServerError -> {
                        _events.tryEmit(TogetherClientEvent.ServerIssue(message = message.message, code = message.code))
                        if (message.code !in SoftServerErrorCodes) {
                            terminal = true
                            break
                        }
                    }

                    else -> {
                        Unit
                    }
                }
            }
        } catch (t: CancellationException) {
            log.d("TogetherDebug", "client runLoop cancelled (intentional teardown)")
            throw t
        } catch (t: Throwable) {
            log.w("TogetherDebug", "client connection loop failed", t)
        } finally {
            log.d("TogetherDebug", "client runLoop ended")
        }
        return terminal
    }

    private companion object {
        const val InitialReconnectDelayMs = 1_000L
        const val MaxReconnectDelayMs = 10_000L
        const val MinEstablishedSessionMs = 5_000L
        val SoftServerErrorCodes = setOf("GUEST_CONTROL_DISABLED", "GUEST_ADD_DISABLED", "HOST_OFFLINE")
    }
}
