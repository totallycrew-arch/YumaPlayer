/*
 * YumaPlayer (2026) | Modified work by MuwMix
 * ArchiveTune (2026) | Original work by © Rukamori
 * GPL-3.0 License | Contributors: see git history
 */

package moe.rukamori.archivetune.together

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
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancelAndJoin
import kotlinx.coroutines.channels.ClosedReceiveChannelException
import kotlinx.coroutines.launch
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import java.util.UUID
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.TimeUnit

sealed class TogetherOnlineHostState {
    data object Idle : TogetherOnlineHostState()

    data object Connecting : TogetherOnlineHostState()

    data class Connected(
        val wsUrl: String,
        val sessionId: String,
        val hostParticipantId: String,
    ) : TogetherOnlineHostState()
}

class TogetherOnlineHost(
    externalScope: CoroutineScope,
    val sessionId: String,
    private val sessionKey: String,
    private val hostId: String,
    private val hostDisplayName: String,
    initialSettings: TogetherRoomSettings,
    clientId: String = UUID.randomUUID().toString(),
    private val bearerToken: String? = null,
    private val log: TogetherLog = TogetherLog.NoOp,
    private val onError: (Throwable) -> Unit = {},
    private val elapsedRealtimeMs: () -> Long = DefaultElapsedRealtimeMs,
) {
    private val client =
        TogetherHttpClients.newKtorClient(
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
        }

    private val scope = CoroutineScope(externalScope.coroutineContext + SupervisorJob())
    private val mutex = Mutex()
    private var settings: TogetherRoomSettings = initialSettings

    private var session: WebSocketSession? = null
    private var loopJob: Job? = null
    private var heartbeatJob: Job? = null
    private var hostParticipantId: String? = null
    private var authorityParticipantId: String? = null

    /** Clock offset to the relay, learned from heartbeat_pong. */
    val clock: TogetherClock = TogetherClock()

    /** Relay-server monotonic time estimate, or null until the first pong. */
    fun serverTimeNowMs(): Long? {
        val snapshot = clock.snapshot()
        if (!snapshot.hasSample) return null
        return elapsedRealtimeMs() + snapshot.estimatedOffsetMs
    }

    /**
     * True while [disconnect] is tearing the socket down on purpose. Intentional closes must not
     * surface as errors: doing so used to re-enter the service's teardown, cancel this coroutine
     * again, and mask the original failure as "StandaloneCoroutine was cancelled".
     */
    @Volatile
    private var closing = false

    private val clientId = clientId.trim().ifBlank { UUID.randomUUID().toString() }.take(64)
    private val normalizedBearerToken: String? = bearerToken?.trim()?.takeIf { it.isNotBlank() }

    private data class Guest(
        val participantId: String,
        val clientId: String,
        val name: String,
        var pending: Boolean,
    )

    private val guests = ConcurrentHashMap<String, Guest>()

    @Volatile
    private var lastParticipants: List<TogetherParticipant> = emptyList()

    var onEvent: ((TogetherServerEvent) -> Unit)? = null

    /**
     * Connects (or reconnects) the host socket and runs it until the session ends.
     *
     * Returns the failure that prevented the socket from ever being established, or null when a
     * session was established and later ended (either via [disconnect] or the socket dropping).
     * Connection lifecycle problems are never reported through [onEvent] — the caller owns the
     * reconnect policy, and only protocol-level failures (e.g. a relay `ServerError`) surface there.
     */
    suspend fun connect(wsUrl: String): Throwable? {
        disconnect()
        closing = false
        clock.reset()
        hostParticipantId = null
        authorityParticipantId = null
        guests.clear()
        lastParticipants = emptyList()

        val trimmed = wsUrl.trim()
        val urls = listOfNotNull(trimmed, alternateWebSocketSchemeOrNull(trimmed)).distinct()

        val token = normalizedBearerToken
        if (token == null) {
            onEvent?.invoke(TogetherServerEvent.Error("Together token is missing"))
            return null
        }

        var lastError: Throwable? = null
        for (candidate in urls) {
            try {
                client.webSocket(
                    urlString = candidate,
                    request = {
                        header("Authorization", "Bearer $token")
                    },
                ) {
                    session = this
                    val hello =
                        ClientHello(
                            protocolVersion = TogetherProtocolVersion,
                            sessionId = sessionId,
                            sessionKey = sessionKey,
                            clientId = clientId,
                            displayName = hostDisplayName.trim(),
                        )
                    send(TogetherJson.json.encodeToString(TogetherMessage.serializer(), hello))
                    startHeartbeat()
                    runLoop(this, candidate)
                }
                return null
            } catch (t: CancellationException) {
                // An intentional cancel (teardown, scope shutdown) is not a connection failure.
                throw t
            } catch (t: Throwable) {
                lastError = t
                log.w("TogetherDebug", "online host connect attempt failed for $candidate", t)
            }
        }

        return lastError
    }

    private fun alternateWebSocketSchemeOrNull(url: String): String? {
        val trimmed = url.trim()
        return when {
            trimmed.startsWith("ws://") -> "wss://${trimmed.removePrefix("ws://")}"
            trimmed.startsWith("wss://") -> "ws://${trimmed.removePrefix("wss://")}"
            else -> null
        }
    }

    fun connectionFailureMessage(t: Throwable?): String {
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

    private fun startHeartbeat() {
        heartbeatJob?.cancel()
        heartbeatJob =
            scope.launch {
                var pingId = 0L
                while (true) {
                    val current = session ?: break
                    runCatching {
                        current.send(
                            TogetherJson.json.encodeToString(
                                TogetherMessage.serializer(),
                                HeartbeatPing(
                                    sessionId = sessionId,
                                    pingId = pingId++,
                                    clientElapsedRealtimeMs = elapsedRealtimeMs(),
                                ),
                            ),
                        )
                    }
                    kotlinx.coroutines.delay(2_000L)
                }
            }
    }

    /** Explicit leave: tells the relay to end the room immediately, then closes. */
    suspend fun leave() {
        val pid = hostParticipantId
        val socket = session
        if (pid != null && socket != null) {
            runCatching {
                socket.send(
                    TogetherJson.json.encodeToString(
                        TogetherMessage.serializer(),
                        ClientLeave(sessionId = sessionId, participantId = pid),
                    ),
                )
            }
        }
        disconnect()
    }

    suspend fun disconnect() {
        closing = true
        heartbeatJob?.cancel()
        heartbeatJob = null
        loopJob?.cancel()
        loopJob?.cancelAndJoin()
        loopJob = null
        runCatching { session?.close(CloseReason(CloseReason.Codes.NORMAL, "Disconnect")) }
        session = null
        hostParticipantId = null
        authorityParticipantId = null
        guests.clear()
        lastParticipants = emptyList()
    }

    fun currentParticipants(): List<TogetherParticipant> = lastParticipants

    suspend fun currentSettings(): TogetherRoomSettings = mutex.withLock { settings }

    suspend fun updateSettings(newSettings: TogetherRoomSettings) {
        mutex.withLock {
            settings = newSettings
        }
    }

    suspend fun approveParticipant(
        participantId: String,
        approved: Boolean,
    ) {
        try {
            val guest = guests[participantId] ?: return
            if (!guest.pending) return

            if (!approved) {
                runCatching {
                    session?.send(
                        TogetherJson.json.encodeToString(
                            TogetherMessage.serializer(),
                            JoinDecision(sessionId = sessionId, participantId = participantId, approved = false),
                        ),
                    )
                }
                guest.pending = false
                return
            }

            guest.pending = false
            runCatching {
                session?.send(
                    TogetherJson.json.encodeToString(
                        TogetherMessage.serializer(),
                        JoinDecision(sessionId = sessionId, participantId = participantId, approved = true),
                    ),
                )
            }
            onEvent?.invoke(
                TogetherServerEvent.ParticipantJoined(
                    TogetherParticipant(
                        id = participantId,
                        name = guest.name,
                        isHost = false,
                        isPending = false,
                        isConnected = true,
                    ),
                ),
            )
            rebuildParticipantsSnapshot()
        } catch (e: CancellationException) {
            throw e
        } catch (e: Exception) {
            onError(e)
        }
    }

    suspend fun kickParticipant(
        participantId: String,
        reason: String?,
    ) {
        if (!guests.containsKey(participantId)) return
        runCatching {
            session?.send(
                TogetherJson.json.encodeToString(
                    TogetherMessage.serializer(),
                    KickParticipant(sessionId = sessionId, participantId = participantId, reason = reason),
                ),
            )
        }
    }

    suspend fun banParticipant(
        participantId: String,
        reason: String?,
    ) {
        if (!guests.containsKey(participantId)) return
        runCatching {
            session?.send(
                TogetherJson.json.encodeToString(
                    TogetherMessage.serializer(),
                    BanParticipant(sessionId = sessionId, participantId = participantId, reason = reason),
                ),
            )
        }
    }

    suspend fun transferHostOwnership(participantId: String) {
        val guest = guests[participantId] ?: return
        if (guest.pending) return
        runCatching {
            session?.send(
                TogetherJson.json.encodeToString(
                    TogetherMessage.serializer(),
                    HostTransfer(sessionId = sessionId, participantId = participantId),
                ),
            )
        }
    }

    suspend fun broadcastRoomState(state: TogetherRoomState) {
        val snapshotSettings = mutex.withLock { settings }
        val activeHostId = authorityParticipantId ?: hostId
        rebuildParticipantsSnapshot()
        val roomState =
            state.copy(
                hostId = activeHostId,
                settings = snapshotSettings,
                participants = lastParticipants,
            )

        runCatching {
            session?.send(
                TogetherJson.json.encodeToString(
                    TogetherMessage.serializer(),
                    RoomStateMessage(roomState),
                ),
            )
        }
    }

    private fun rebuildParticipantsSnapshot() {
        val activeHostId = authorityParticipantId ?: hostId
        val host =
            TogetherParticipant(
                id = hostId,
                name = hostDisplayName,
                isHost = activeHostId == hostId,
                isPending = false,
                isConnected = true,
            )

        val guestList =
            guests.values
                .sortedBy { it.name.lowercase() }
                .map {
                    TogetherParticipant(
                        id = it.participantId,
                        name = it.name,
                        isHost = it.participantId == activeHostId,
                        isPending = it.pending,
                        isConnected = true,
                    )
                }

        lastParticipants =
            buildList {
                add(host)
                addAll(guestList)
            }
    }

    private suspend fun runLoop(
        session: WebSocketSession,
        wsUrl: String,
    ) {
        loopJob =
            scope.launch {
                try {
                    while (true) {
                        val frame =
                            try {
                                session.incoming.receive()
                            } catch (_: ClosedReceiveChannelException) {
                                break
                            }

                        val text = (frame as? Frame.Text)?.readText() ?: continue
                        val message =
                            runCatching { TogetherJson.json.decodeFromString(TogetherMessage.serializer(), text) }
                                .getOrElse {
                                    // A single bad frame must not tear the whole session down.
                                    log.w("TogetherDebug", "online host dropped undecodable message", it)
                                    continue
                                }

                        when (message) {
                            is ServerWelcome -> {
                                if (message.sessionId == sessionId) {
                                    hostParticipantId = message.participantId
                                    mutex.withLock { settings = message.settings }
                                    authorityParticipantId = hostId
                                }
                            }

                            is JoinRequest -> {
                                if (message.sessionId == sessionId) {
                                    val participant = message.participant.copy(isHost = false, isConnected = true, isPending = true)
                                    guests[participant.id] =
                                        Guest(
                                            participantId = participant.id,
                                            clientId = "",
                                            name = participant.name,
                                            pending = true,
                                        )
                                    rebuildParticipantsSnapshot()
                                    onEvent?.invoke(TogetherServerEvent.JoinRequested(participant))
                                }
                            }

                            is ParticipantJoined -> {
                                if (message.sessionId == sessionId) {
                                    val participant = message.participant.copy(isHost = false, isConnected = true, isPending = false)
                                    guests[participant.id] =
                                        Guest(
                                            participantId = participant.id,
                                            clientId = "",
                                            name = participant.name,
                                            pending = false,
                                        )
                                    rebuildParticipantsSnapshot()
                                    onEvent?.invoke(TogetherServerEvent.ParticipantJoined(participant))
                                }
                            }

                            is ParticipantLeft -> {
                                if (message.sessionId == sessionId) {
                                    guests.remove(message.participantId)
                                    if (authorityParticipantId == message.participantId) {
                                        authorityParticipantId = hostId
                                    }
                                    rebuildParticipantsSnapshot()
                                    onEvent?.invoke(TogetherServerEvent.ParticipantLeft(message.participantId, message.reason))
                                }
                            }

                            is RoomStateMessage -> {
                                if (message.state.sessionId == sessionId) {
                                    onEvent?.invoke(TogetherServerEvent.RoomStateReceived(message.state))
                                }
                            }

                            is HostTransferred -> {
                                if (message.sessionId == sessionId) {
                                    authorityParticipantId = message.participantId
                                    rebuildParticipantsSnapshot()
                                    onEvent?.invoke(TogetherServerEvent.HostTransferred(message.participantId))
                                }
                            }

                            is ControlRequest -> {
                                if (message.sessionId == sessionId) onEvent?.invoke(TogetherServerEvent.ControlRequested(message))
                            }

                            is AddTrackRequest -> {
                                if (message.sessionId == sessionId) onEvent?.invoke(TogetherServerEvent.AddTrackRequested(message))
                            }

                            is HeartbeatPong -> {
                                if (message.sessionId == sessionId) {
                                    clock.onPong(
                                        sentAtElapsedMs = message.clientElapsedRealtimeMs,
                                        receivedAtElapsedMs = elapsedRealtimeMs(),
                                        serverElapsedMs = message.serverElapsedRealtimeMs,
                                    )
                                }
                            }

                            is HostOffline -> {
                                if (message.sessionId == sessionId) {
                                    log.d("TogetherDebug", "online host received host_offline (relay noticed socket loss)")
                                }
                            }

                            is HostOnline -> {
                                if (message.sessionId == sessionId) {
                                    log.d("TogetherDebug", "online host received host_online")
                                }
                            }

                            is ServerError -> {
                                log.w("TogetherDebug", "online host server error: ${message.message} (${message.code})")
                                onEvent?.invoke(TogetherServerEvent.Error(message.message))
                            }

                            else -> {
                                Unit
                            }
                        }
                    }
                } catch (t: CancellationException) {
                    throw t
                } catch (t: Throwable) {
                    // End the loop quietly: connect() returns to the service-side reconnect loop,
                    // which decides whether to retry. Emitting an Error here used to trigger
                    // stopTogetherInternal(), which cancelled this coroutine again and masked the
                    // real cause as "Connection failed: StandaloneCoroutine was cancelled".
                    log.w("TogetherDebug", "online host connection loop failed", t)
                } finally {
                    heartbeatJob?.cancel()
                    heartbeatJob = null
                    hostParticipantId = null
                    authorityParticipantId = null
                    guests.clear()
                    lastParticipants = emptyList()
                    runCatching { session.close(CloseReason(CloseReason.Codes.NORMAL, "Disconnected")) }
                    if (!closing) {
                        log.d("TogetherDebug", "online host socket ended unexpectedly, reconnect loop will retry")
                    }
                }
            }
        loopJob?.join()
    }
}
