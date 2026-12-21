/*
 * YumaPlayer (2026) | Original work by MuwMix / GPL-3.0 License
 */

package re.muwmix.yuma.playback.together

import re.muwmix.yuma.playback.MusicService

import android.content.Intent
import android.os.SystemClock
import android.widget.Toast
import androidx.datastore.preferences.core.edit
import androidx.media3.common.Player
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import re.muwmix.yuma.BuildConfig
import re.muwmix.yuma.MainActivity
import re.muwmix.yuma.R
import re.muwmix.yuma.extensions.SilentHandler
import re.muwmix.yuma.extensions.mediaItems
import re.muwmix.yuma.extensions.metadata
import re.muwmix.yuma.extensions.toMediaItem
import re.muwmix.yuma.together.DataStoreTogetherOnlineConfig
import re.muwmix.yuma.together.TimberTogetherLog
import moe.rukamori.archivetune.together.TogetherPlaybackSync
import moe.rukamori.archivetune.together.TogetherTrackIds
import re.muwmix.yuma.utils.dataStore
import re.muwmix.yuma.utils.get
import re.muwmix.yuma.utils.getAsync
import re.muwmix.yuma.utils.reportException
import timber.log.Timber
import java.util.concurrent.ConcurrentHashMap

/** How long the host keeps retrying after an established session drops (measured from the drop). */
private const val ReconnectAfterDropWindowMs = 150_000L

/**
 * Minimum uptime for connect() to count as "a session actually ran". Guards the drop window
 * against a server that accepts the socket and closes it immediately, which would otherwise
 * refresh the window forever.
 */
private const val MinEstablishedSessionMs = 5_000L

internal data class TogetherPendingGuestControl(
    val desiredIsPlaying: Boolean? = null,
    val desiredIndex: Int? = null,
    val desiredTrackId: String? = null,
    val requestedAtElapsedMs: Long,
    val expiresAtElapsedMs: Long,
)

@Volatile
internal var togetherPendingGuestControl: TogetherPendingGuestControl? = null
internal val togetherParticipantNames = ConcurrentHashMap<String, String>()
private var lastTogetherNoticeAtElapsedMs: Long = 0L
private var lastTogetherNoticeKey: String? = null

internal fun MusicService.showTogetherNotice(
    message: String,
    key: String? = null,
) {
    val now = android.os.SystemClock.elapsedRealtime()
    val normalizedKey = key ?: message
    if (normalizedKey == lastTogetherNoticeKey && now - lastTogetherNoticeAtElapsedMs < 1200L) return
    lastTogetherNoticeKey = normalizedKey
    lastTogetherNoticeAtElapsedMs = now
    scope.launch(SilentHandler) {
        Toast.makeText(this@showTogetherNotice, message, Toast.LENGTH_SHORT).show()
    }
}

internal fun MusicService.startTogetherHost(
    port: Int,
    displayName: String,
    settings: moe.rukamori.archivetune.together.TogetherRoomSettings,
) {
    ensureScopesActive()
    scope.launch(SilentHandler) {
        togetherSessionState.value = moe.rukamori.archivetune.together.TogetherSessionState.Idle
    }

    ioScope.launch(SilentHandler) {
        stopTogetherInternal()
        togetherIsOnlineSession = false

        val localIp = getLocalIpv4Address()
        val sessionId =
            java.util.UUID
                .randomUUID()
                .toString()
        val sessionKey =
            java.util.UUID
                .randomUUID()
                .toString()
        val joinInfo =
            moe.rukamori.archivetune.together.TogetherJoinInfo(
                host = localIp ?: "127.0.0.1",
                port = port,
                sessionId = sessionId,
                sessionKey = sessionKey,
            )
        val joinLink =
            moe.rukamori.archivetune.together.TogetherLink
                .encode(joinInfo)

        val server =
            moe.rukamori.archivetune.together.TogetherServer(
                scope = ioScope,
                sessionId = sessionId,
                sessionKey = sessionKey,
                hostDisplayName = displayName.trim().ifBlank { getString(R.string.app_name) },
                initialSettings = settings,
                hostParticipantId = togetherHostId,
                elapsedRealtimeMs = { SystemClock.elapsedRealtime() },
            )

        server.onEvent = { event ->
            ioScope.launch(SilentHandler) {
                // Ignore events from a server instance that has already been replaced/stopped.
                if (togetherServer !== server) return@launch
                handleTogetherHostEvent(event) { server.currentSettings() }
            }
        }

        server.start(port)
        togetherServer = server

        scope.launch(SilentHandler) {
            togetherSessionState.value =
                moe.rukamori.archivetune.together.TogetherSessionState.Hosting(
                    sessionId = sessionId,
                    joinLink = joinLink,
                    localAddressHint = localIp,
                    port = port,
                    settings = settings,
                    roomState = null,
                )
        }

        togetherBroadcastJob =
            ioScope.launch(SilentHandler) {
                var lastRevision = -1L
                var lastSignature = ""
                var lastBroadcastAtElapsedMs = 0L
                while (togetherServer === server) {
                    if (togetherAuthorityParticipantId == null || togetherAuthorityParticipantId == togetherHostId) {
                        val state = buildTogetherRoomState(sessionId = sessionId, hostId = togetherHostId)
                        val settings = server.currentSettings()
                        val participants = server.currentParticipants()
                        val signature =
                            settings.toString() +
                                participants.joinToString("|") { "${it.id}:${it.name}:${it.isHost}:${it.isPending}:${it.isConnected}" }
                        val nowElapsed = SystemClock.elapsedRealtime()
                        val due =
                            state.revision != lastRevision ||
                                signature != lastSignature ||
                                nowElapsed - lastBroadcastAtElapsedMs >= TogetherPlaybackSync.IdleBroadcastIntervalMs
                        if (due) {
                            server.broadcastRoomState(state)
                            lastRevision = state.revision
                            lastSignature = signature
                            lastBroadcastAtElapsedMs = nowElapsed
                            scope.launch(SilentHandler) {
                                val hosting = togetherSessionState.value as? moe.rukamori.archivetune.together.TogetherSessionState.Hosting
                                if (hosting?.sessionId == sessionId) {
                                    togetherSessionState.value =
                                        hosting.copy(
                                            settings = settings,
                                            roomState =
                                                state.copy(
                                                    participants = participants,
                                                    settings = settings,
                                                ),
                                        )
                                }
                            }
                        }
                    }
                    kotlinx.coroutines.delay(TogetherPlaybackSync.HostPollIntervalMs)
                }
            }
    }
}

internal fun MusicService.togetherOnlineErrorMessage(t: Throwable): String =
    when (val kind = moe.rukamori.archivetune.together.classifyOnlineError(t)) {
        moe.rukamori.archivetune.together.TogetherOnlineErrorKind.SessionNotFound ->
            getString(R.string.together_session_not_found)

        moe.rukamori.archivetune.together.TogetherOnlineErrorKind.ServerError ->
            getString(R.string.together_server_error)

        is moe.rukamori.archivetune.together.TogetherOnlineErrorKind.WithMessage -> kind.message

        moe.rukamori.archivetune.together.TogetherOnlineErrorKind.ServerUnreachable ->
            getString(R.string.together_server_unreachable)

        moe.rukamori.archivetune.together.TogetherOnlineErrorKind.TimedOut ->
            getString(R.string.together_connection_timed_out)

        moe.rukamori.archivetune.together.TogetherOnlineErrorKind.Unknown ->
            getString(R.string.network_unavailable)
    }

internal fun MusicService.startTogetherOnlineHost(
    displayName: String,
    settings: moe.rukamori.archivetune.together.TogetherRoomSettings,
) {
    ensureScopesActive()
    scope.launch(SilentHandler) {
        togetherSessionState.value = moe.rukamori.archivetune.together.TogetherSessionState.Idle
    }

    ioScope.launch(SilentHandler) {
        stopTogetherInternal()
        togetherIsOnlineSession = true

        val baseUrl =
            moe.rukamori.archivetune.together.TogetherOnlineEndpoint
                .baseUrlOrNull(DataStoreTogetherOnlineConfig(dataStore))
        if (baseUrl == null) {
            scope.launch(SilentHandler) {
                togetherSessionState.value =
                    moe.rukamori.archivetune.together.TogetherSessionState.Error(
                        message = getString(R.string.together_online_not_configured),
                        recoverable = true,
                    )
            }
            return@launch
        }

        val togetherToken =
            moe.rukamori.archivetune.together.TogetherOnlineEndpoint
                .bearerTokenOrNull(DataStoreTogetherOnlineConfig(dataStore), BuildConfig.TOGETHER_BEARER_TOKEN)
        if (togetherToken == null) {
            scope.launch(SilentHandler) {
                togetherSessionState.value =
                    moe.rukamori.archivetune.together.TogetherSessionState.Error(
                        message = getString(R.string.together_token_missing),
                        recoverable = true,
                    )
            }
            return@launch
        }

        val api =
            moe.rukamori.archivetune.together
                .TogetherOnlineApi(baseUrl = baseUrl, bearerToken = togetherToken)
        val hostName = displayName.trim().ifBlank { getString(R.string.app_name) }

        val created =
            runCatching {
                api.createSession(
                    hostDisplayName = hostName,
                    settings = settings,
                )
            }.getOrElse { t ->
                scope.launch(SilentHandler) {
                    togetherSessionState.value =
                        moe.rukamori.archivetune.together.TogetherSessionState.Error(
                            message = togetherOnlineErrorMessage(t),
                            recoverable = true,
                        )
                }
                reportException(t)
                return@launch
            }

        val onlineHost =
            moe.rukamori.archivetune.together.TogetherOnlineHost(
                externalScope = ioScope,
                sessionId = created.sessionId,
                sessionKey = created.hostKey,
                hostId = togetherHostId,
                hostDisplayName = hostName,
                initialSettings = created.settings,
                clientId = getOrCreateTogetherClientId(),
                bearerToken = togetherToken,
                log = TimberTogetherLog(),
                onError = { reportException(it) },
            )

        onlineHost.onEvent = { event ->
            ioScope.launch(SilentHandler) {
                // A dying old host instance must never tear down the current session.
                if (togetherOnlineHost !== onlineHost) return@launch
                Timber.tag("TogetherDebug").d("online host event: $event")
                handleTogetherHostEvent(event) { onlineHost.currentSettings() }
            }
        }

        togetherOnlineHost = onlineHost

        scope.launch(SilentHandler) {
            togetherSessionState.value =
                moe.rukamori.archivetune.together.TogetherSessionState.HostingOnline(
                    sessionId = created.sessionId,
                    code = created.code,
                    settings = created.settings,
                    roomState = null,
                )
        }

        val wsUrl =
            moe.rukamori.archivetune.together.TogetherOnlineEndpoint.onlineWebSocketUrlOrNull(
                rawWsUrl = created.wsUrl,
                baseUrl = baseUrl,
            )
        if (wsUrl == null) {
            scope.launch(SilentHandler) {
                togetherSessionState.value =
                    moe.rukamori.archivetune.together.TogetherSessionState.Error(
                        message = getString(R.string.together_invalid_server_url),
                        recoverable = true,
                    )
            }
            ioScope.launch(SilentHandler) { stopTogetherInternal() }
            return@launch
        }

        togetherOnlineConnectJob?.cancel()
        togetherOnlineConnectJob =
            ioScope.launch(SilentHandler) {
                // Own the reconnect policy here: connect() returns null once an established
                // session ends (socket drop); a Throwable means it never connected at all.
                // The HostingOnline state — and with it the session code — stays untouched so
                // guests never see the room disappear across a reconnect.
                var retryDelayMs = 1_000L
                var failedAttempts = 0
                // 0 until the first established session ends, then 150s measured from THAT
                // drop. Anchoring this to job start made any session longer than 150s give up
                // instantly on its first drop (the deadline was already in the past).
                var dropDeadlineElapsedMs = 0L
                while (togetherOnlineHost === onlineHost) {
                    val connectStartedAtElapsedMs = SystemClock.elapsedRealtime()
                    val failure = onlineHost.connect(wsUrl)
                    if (togetherOnlineHost !== onlineHost) return@launch

                    // connect() also returns null when the socket opens and dies right away
                    // (runLoop swallows the close). Only count sessions that actually ran as
                    // established, so a server that accepts-then-closes cannot keep the drop
                    // window refreshed forever.
                    val sessionRanMs = SystemClock.elapsedRealtime() - connectStartedAtElapsedMs
                    if (failure == null && sessionRanMs >= MinEstablishedSessionMs) {
                        // A session ran and ended: fresh backoff and a fresh drop window.
                        failedAttempts = 0
                        retryDelayMs = 1_000L
                        dropDeadlineElapsedMs =
                            SystemClock.elapsedRealtime() + ReconnectAfterDropWindowMs
                    } else {
                        ++failedAttempts
                    }

                    val giveUp =
                        if (dropDeadlineElapsedMs == 0L) {
                            // Never got a session up: give up after 3 quick failures.
                            failedAttempts >= 3
                        } else {
                            // Had a session: keep retrying until the drop window expires,
                            // regardless of how many individual attempts fail inside it.
                            SystemClock.elapsedRealtime() >= dropDeadlineElapsedMs
                        }

                    if (giveUp) {
                        val message =
                            failure?.let { onlineHost.connectionFailureMessage(it) }
                                ?: getString(R.string.network_unavailable)
                        Timber.tag("TogetherDebug")
                            .w(failure, "online host gave up reconnecting: $message")
                        // Run teardown from a separate job: stopTogetherInternal cancels this
                        // very coroutine, and doing that in place would abort the cleanup.
                        ioScope.launch(SilentHandler) {
                            togetherSessionState.value =
                                moe.rukamori.archivetune.together.TogetherSessionState.Error(
                                    message = message,
                                    recoverable = true,
                                )
                            stopTogetherInternal()
                        }
                        return@launch
                    }

                    Timber.tag("TogetherDebug")
                        .d("online host reconnect attempt in ${retryDelayMs}ms (failure=$failure)")
                    delay(retryDelayMs)
                    retryDelayMs = (retryDelayMs * 2).coerceAtMost(30_000L)
                }
            }

        togetherBroadcastJob =
            ioScope.launch(SilentHandler) {
                var lastRevision = -1L
                var lastSignature = ""
                var lastBroadcastAtElapsedMs = 0L
                while (togetherOnlineHost === onlineHost) {
                    if (togetherAuthorityParticipantId == null || togetherAuthorityParticipantId == togetherHostId) {
                        val state =
                            buildTogetherRoomState(
                                sessionId = created.sessionId,
                                hostId = togetherHostId,
                            )
                        val currentSettings = onlineHost.currentSettings()
                        val participants = onlineHost.currentParticipants()
                        val signature =
                            currentSettings.toString() +
                                participants.joinToString("|") { "${it.id}:${it.name}:${it.isHost}:${it.isPending}:${it.isConnected}" }
                        val nowElapsed = SystemClock.elapsedRealtime()
                        val due =
                            state.revision != lastRevision ||
                                signature != lastSignature ||
                                nowElapsed - lastBroadcastAtElapsedMs >= TogetherPlaybackSync.IdleBroadcastIntervalMs
                        if (due) {
                            onlineHost.broadcastRoomState(state)
                            lastRevision = state.revision
                            lastSignature = signature
                            lastBroadcastAtElapsedMs = nowElapsed
                            scope.launch(SilentHandler) {
                                val hosting =
                                    togetherSessionState.value as? moe.rukamori.archivetune.together.TogetherSessionState.HostingOnline
                                if (hosting?.sessionId == created.sessionId) {
                                    togetherSessionState.value =
                                        hosting.copy(
                                            settings = currentSettings,
                                            roomState =
                                                state.copy(
                                                    participants = participants,
                                                    settings = currentSettings,
                                                ),
                                        )
                                }
                            }
                        }
                    }
                    kotlinx.coroutines.delay(TogetherPlaybackSync.HostPollIntervalMs)
                }
            }
    }
}

internal fun MusicService.joinTogether(
    rawLink: String,
    displayName: String,
) {
    ensureScopesActive()
    val joinInfo =
        moe.rukamori.archivetune.together.TogetherLink
            .decode(rawLink)
    if (joinInfo == null) {
        scope.launch(SilentHandler) {
            togetherSessionState.value =
                moe.rukamori.archivetune.together.TogetherSessionState.Error(
                    message = getString(R.string.invalid_link),
                    recoverable = true,
                )
        }
        return
    }

    scope.launch(SilentHandler) {
        togetherSessionState.value =
            moe.rukamori.archivetune.together.TogetherSessionState
                .Joining(joinInfo.toDeepLink())
    }

    ioScope.launch(SilentHandler) {
        stopTogetherInternal()
        togetherIsOnlineSession = false
        val client =
            moe.rukamori.archivetune.together.TogetherClient(
                ioScope,
                clientId = getOrCreateTogetherClientId(),
                log = TimberTogetherLog(),
                elapsedRealtimeMs = { SystemClock.elapsedRealtime() },
            )
        togetherClient = client
        togetherClock =
            moe.rukamori.archivetune.together
                .TogetherClock()
        togetherSelfParticipantId = null
        togetherLastAppliedQueueHash = null
        resetTogetherGuestSyncTracking()

        val collectorDeathHandler =
            kotlinx.coroutines.CoroutineExceptionHandler { _, t ->
                timber.log.Timber.tag("TogetherDebug").w(t, "client events collector died")
            }
        togetherRoomStateJob?.cancel()
        togetherRoomStateJob =
            ioScope.launch(collectorDeathHandler) {
                client.roomState.collect { state ->
                    if (state == null) return@collect
                    try {
                        applyRemoteRoomState(state)
                    } catch (t: kotlinx.coroutines.CancellationException) {
                        throw t
                    } catch (t: Throwable) {
                        Timber.tag("TogetherDebug").w(t, "applyRemoteRoomState failed")
                    }
                }
            }
        togetherClientEventsJob?.cancel()
        togetherClientEventsJob =
            ioScope.launch(collectorDeathHandler) {
                client.events.collect { event ->
                    when (event) {
                        is moe.rukamori.archivetune.together.TogetherClientEvent.Welcome -> {
                            togetherSelfParticipantId = event.welcome.participantId
                            scope.launch(SilentHandler) {
                                val state = togetherSessionState.value
                                if (state is moe.rukamori.archivetune.together.TogetherSessionState.Joining) {
                                    val selfName = displayName.trim().ifBlank { getString(R.string.together_role_guest) }
                                    val initial =
                                        moe.rukamori.archivetune.together.TogetherRoomState(
                                            sessionId = joinInfo.sessionId,
                                            hostId = togetherHostId,
                                            participants =
                                                listOf(
                                                    moe.rukamori.archivetune.together.TogetherParticipant(
                                                        id = event.welcome.participantId,
                                                        name = selfName,
                                                        isHost = false,
                                                        isPending = event.welcome.isPending,
                                                        isConnected = true,
                                                    ),
                                                ),
                                            settings = event.welcome.settings,
                                            queue = emptyList(),
                                            queueHash = "",
                                            currentIndex = 0,
                                            isPlaying = false,
                                            positionMs = 0L,
                                            repeatMode = 0,
                                            shuffleEnabled = false,
                                            sentAtElapsedRealtimeMs = android.os.SystemClock.elapsedRealtime(),
                                        )
                                    togetherSessionState.value =
                                        moe.rukamori.archivetune.together.TogetherSessionState.Joined(
                                            role = moe.rukamori.archivetune.together.TogetherRole.Guest,
                                            sessionId = joinInfo.sessionId,
                                            selfParticipantId = event.welcome.participantId,
                                            roomState = initial,
                                        )
                                }
                            }
                            startTogetherHeartbeat(joinInfo.sessionId, client)
                        }

                        is moe.rukamori.archivetune.together.TogetherClientEvent.HostOffline -> {
                            togetherHostOffline = true
                            val seconds = ((event.graceMs + 999L) / 1000L).coerceAtLeast(1L)
                            showTogetherNotice(getString(R.string.together_host_offline_grace, seconds), key = "HOST_OFFLINE_GRACE")
                        }

                        is moe.rukamori.archivetune.together.TogetherClientEvent.HostOnline -> {
                            togetherHostOffline = false
                            showTogetherNotice(getString(R.string.together_host_reconnected), key = "HOST_ONLINE")
                        }

                        is moe.rukamori.archivetune.together.TogetherClientEvent.Reconnecting -> {
                            Timber.tag("TogetherDebug").d("client reconnecting attempt=${event.attempt}")
                        }

                        is moe.rukamori.archivetune.together.TogetherClientEvent.HostTransferred -> {
                            handleTogetherClientHostTransferred(event.transfer)
                        }

                        is moe.rukamori.archivetune.together.TogetherClientEvent.ControlRequested -> {
                            val joined =
                                togetherSessionState.value as? moe.rukamori.archivetune.together.TogetherSessionState.Joined
                            if (togetherAuthorityParticipantId == togetherSelfParticipantId &&
                                joined?.roomState?.settings?.allowGuestsToControlPlayback == true
                            ) {
                                togetherCoordinator.noteRemoteAction(event.request.participantId)
                                applyHostControl(event.request.action)
                            }
                        }

                        is moe.rukamori.archivetune.together.TogetherClientEvent.AddTrackRequested -> {
                            val joined =
                                togetherSessionState.value as? moe.rukamori.archivetune.together.TogetherSessionState.Joined
                            if (togetherAuthorityParticipantId == togetherSelfParticipantId &&
                                joined?.roomState?.settings?.allowGuestsToAddTracks == true
                            ) {
                                togetherCoordinator.noteRemoteAction(event.request.participantId)
                                applyHostAddTrack(event.request.track, event.request.mode)
                            }
                        }

                        is moe.rukamori.archivetune.together.TogetherClientEvent.JoinDecision -> {
                            if (!event.decision.approved) {
                                scope.launch(SilentHandler) {
                                    togetherSessionState.value =
                                        moe.rukamori.archivetune.together.TogetherSessionState.Error(
                                            message = getString(R.string.not_allowed),
                                            recoverable = true,
                                        )
                                }
                                ioScope.launch(SilentHandler) { stopTogetherInternal() }
                            }
                        }

                        is moe.rukamori.archivetune.together.TogetherClientEvent.ServerIssue -> {
                            Timber.tag("Together").w("server issue (lan) code=${event.code.orEmpty()} message=${event.message}")
                            when (event.code) {
                                "GUEST_CONTROL_DISABLED" -> {
                                    showTogetherNotice(event.message, key = "GUEST_CONTROL_DISABLED")
                                    val joined =
                                        togetherSessionState.value as? moe.rukamori.archivetune.together.TogetherSessionState.Joined
                                    if (joined?.role is moe.rukamori.archivetune.together.TogetherRole.Guest) {
                                        togetherPendingGuestControl = null
                                        togetherLastSentControlAction = null
                                        scope.launch(SilentHandler) { applyRemoteRoomState(joined.roomState, force = true) }
                                    }
                                }

                                "GUEST_ADD_DISABLED" -> {
                                    showTogetherNotice(event.message, key = "GUEST_ADD_DISABLED")
                                }

                                "HOST_OFFLINE" -> {
                                    showTogetherNotice(event.message, key = "HOST_OFFLINE")
                                }

                                else -> {
                                    scope.launch(SilentHandler) {
                                        togetherSessionState.value =
                                            moe.rukamori.archivetune.together.TogetherSessionState.Error(
                                                message = event.message,
                                                recoverable = true,
                                            )
                                    }
                                    ioScope.launch(SilentHandler) { stopTogetherInternal() }
                                }
                            }
                        }

                        is moe.rukamori.archivetune.together.TogetherClientEvent.HeartbeatPong -> {
                            val clock = togetherClock ?: return@collect
                            clock.onPong(
                                sentAtElapsedMs = event.pong.clientElapsedRealtimeMs,
                                receivedAtElapsedMs = event.receivedAtElapsedRealtimeMs,
                                serverElapsedMs = event.pong.serverElapsedRealtimeMs,
                            )
                        }

                        is moe.rukamori.archivetune.together.TogetherClientEvent.Error -> {
                            scope.launch(SilentHandler) {
                                togetherSessionState.value =
                                    moe.rukamori.archivetune.together.TogetherSessionState.Error(
                                        message = event.message,
                                        recoverable = true,
                                    )
                            }
                            ioScope.launch(SilentHandler) { stopTogetherInternal() }
                        }

                        moe.rukamori.archivetune.together.TogetherClientEvent.Disconnected -> {
                            val current = togetherSessionState.value
                            if (current is moe.rukamori.archivetune.together.TogetherSessionState.Idle) return@collect
                            scope.launch(SilentHandler) {
                                val currentState = togetherSessionState.value
                                togetherSessionState.value =
                                    moe.rukamori.archivetune.together.TogetherSessionState.Error(
                                        message =
                                            if (currentState is moe.rukamori.archivetune.together.TogetherSessionState.Joined &&
                                                currentState.role is moe.rukamori.archivetune.together.TogetherRole.Guest
                                            ) {
                                                getString(R.string.together_host_left_session)
                                            } else {
                                                getString(R.string.network_unavailable)
                                            },
                                        recoverable = true,
                                    )
                            }
                            ioScope.launch(SilentHandler) { stopTogetherInternal() }
                        }
                    }
                }
            }

        client.connect(joinInfo, displayName.trim().ifBlank { getString(R.string.together_role_guest) })
    }
}

internal fun MusicService.joinTogetherOnline(
    code: String,
    displayName: String,
) {
    ensureScopesActive()
    val trimmedCode = code.trim()
    if (trimmedCode.isBlank()) {
        scope.launch(SilentHandler) {
            togetherSessionState.value =
                moe.rukamori.archivetune.together.TogetherSessionState.Error(
                    message = getString(R.string.invalid_code),
                    recoverable = true,
                )
        }
        return
    }

    scope.launch(SilentHandler) {
        togetherSessionState.value =
            moe.rukamori.archivetune.together.TogetherSessionState
                .JoiningOnline(trimmedCode)
    }

    ioScope.launch(SilentHandler) {
        stopTogetherInternal()
        togetherIsOnlineSession = true

        val baseUrl =
            moe.rukamori.archivetune.together.TogetherOnlineEndpoint
                .baseUrlOrNull(DataStoreTogetherOnlineConfig(dataStore))
        if (baseUrl == null) {
            scope.launch(SilentHandler) {
                togetherSessionState.value =
                    moe.rukamori.archivetune.together.TogetherSessionState.Error(
                        message = getString(R.string.together_online_not_configured),
                        recoverable = true,
                    )
            }
            return@launch
        }

        val togetherToken =
            moe.rukamori.archivetune.together.TogetherOnlineEndpoint
                .bearerTokenOrNull(DataStoreTogetherOnlineConfig(dataStore), BuildConfig.TOGETHER_BEARER_TOKEN)
        if (togetherToken == null) {
            scope.launch(SilentHandler) {
                togetherSessionState.value =
                    moe.rukamori.archivetune.together.TogetherSessionState.Error(
                        message = getString(R.string.together_token_missing),
                        recoverable = true,
                    )
            }
            return@launch
        }

        val api =
            moe.rukamori.archivetune.together
                .TogetherOnlineApi(baseUrl = baseUrl, bearerToken = togetherToken)
        val resolved =
            runCatching { api.resolveCode(trimmedCode) }
                .getOrElse { t ->
                    scope.launch(SilentHandler) {
                        togetherSessionState.value =
                            moe.rukamori.archivetune.together.TogetherSessionState.Error(
                                message = togetherOnlineErrorMessage(t),
                                recoverable = true,
                            )
                    }
                    reportException(t)
                    return@launch
                }

        val client =
            moe.rukamori.archivetune.together.TogetherClient(
                ioScope,
                clientId = getOrCreateTogetherClientId(),
                bearerToken = togetherToken,
                log = TimberTogetherLog(),
                elapsedRealtimeMs = { SystemClock.elapsedRealtime() },
            )
        togetherClient = client
        togetherClock =
            moe.rukamori.archivetune.together
                .TogetherClock()
        togetherSelfParticipantId = null
        togetherLastAppliedQueueHash = null
        resetTogetherGuestSyncTracking()

        val collectorDeathHandler =
            kotlinx.coroutines.CoroutineExceptionHandler { _, t ->
                timber.log.Timber.tag("TogetherDebug").w(t, "client events collector died")
            }
        togetherRoomStateJob?.cancel()
        togetherRoomStateJob =
            ioScope.launch(collectorDeathHandler) {
                client.roomState.collect { state ->
                    if (state == null) return@collect
                    try {
                        applyRemoteRoomState(state)
                    } catch (t: kotlinx.coroutines.CancellationException) {
                        throw t
                    } catch (t: Throwable) {
                        Timber.tag("TogetherDebug").w(t, "applyRemoteRoomState failed")
                    }
                }
            }
        togetherClientEventsJob?.cancel()
        togetherClientEventsJob =
            ioScope.launch(collectorDeathHandler) {
                client.events.collect { event ->
                    when (event) {
                        is moe.rukamori.archivetune.together.TogetherClientEvent.Welcome -> {
                            togetherSelfParticipantId = event.welcome.participantId
                            scope.launch(SilentHandler) {
                                val state = togetherSessionState.value
                                if (state is moe.rukamori.archivetune.together.TogetherSessionState.JoiningOnline) {
                                    val selfName = displayName.trim().ifBlank { getString(R.string.together_role_guest) }
                                    val initial =
                                        moe.rukamori.archivetune.together.TogetherRoomState(
                                            sessionId = resolved.sessionId,
                                            hostId = togetherHostId,
                                            participants =
                                                listOf(
                                                    moe.rukamori.archivetune.together.TogetherParticipant(
                                                        id = event.welcome.participantId,
                                                        name = selfName,
                                                        isHost = false,
                                                        isPending = event.welcome.isPending,
                                                        isConnected = true,
                                                    ),
                                                ),
                                            settings = event.welcome.settings,
                                            queue = emptyList(),
                                            queueHash = "",
                                            currentIndex = 0,
                                            isPlaying = false,
                                            positionMs = 0L,
                                            repeatMode = 0,
                                            shuffleEnabled = false,
                                            sentAtElapsedRealtimeMs = android.os.SystemClock.elapsedRealtime(),
                                        )
                                    timber.log.Timber.tag("TogetherDebug")
                                        .d("welcomeInitial: emitting Joined(isPlaying=false, queue=0) for session=${resolved.sessionId}")
                                    togetherSessionState.value =
                                        moe.rukamori.archivetune.together.TogetherSessionState.Joined(
                                            role = moe.rukamori.archivetune.together.TogetherRole.Guest,
                                            sessionId = resolved.sessionId,
                                            selfParticipantId = event.welcome.participantId,
                                            roomState = initial,
                                        )
                                }
                            }
                            startTogetherHeartbeat(resolved.sessionId, client)
                        }

                        is moe.rukamori.archivetune.together.TogetherClientEvent.HostOffline -> {
                            togetherHostOffline = true
                            val seconds = ((event.graceMs + 999L) / 1000L).coerceAtLeast(1L)
                            showTogetherNotice(getString(R.string.together_host_offline_grace, seconds), key = "HOST_OFFLINE_GRACE")
                        }

                        is moe.rukamori.archivetune.together.TogetherClientEvent.HostOnline -> {
                            togetherHostOffline = false
                            showTogetherNotice(getString(R.string.together_host_reconnected), key = "HOST_ONLINE")
                        }

                        is moe.rukamori.archivetune.together.TogetherClientEvent.Reconnecting -> {
                            Timber.tag("TogetherDebug").d("client reconnecting attempt=${event.attempt}")
                        }

                        is moe.rukamori.archivetune.together.TogetherClientEvent.HostTransferred -> {
                            handleTogetherClientHostTransferred(event.transfer)
                        }

                        is moe.rukamori.archivetune.together.TogetherClientEvent.ControlRequested -> {
                            val joined =
                                togetherSessionState.value as? moe.rukamori.archivetune.together.TogetherSessionState.Joined
                            if (togetherAuthorityParticipantId == togetherSelfParticipantId &&
                                joined?.roomState?.settings?.allowGuestsToControlPlayback == true
                            ) {
                                togetherCoordinator.noteRemoteAction(event.request.participantId)
                                applyHostControl(event.request.action)
                            }
                        }

                        is moe.rukamori.archivetune.together.TogetherClientEvent.AddTrackRequested -> {
                            val joined =
                                togetherSessionState.value as? moe.rukamori.archivetune.together.TogetherSessionState.Joined
                            if (togetherAuthorityParticipantId == togetherSelfParticipantId &&
                                joined?.roomState?.settings?.allowGuestsToAddTracks == true
                            ) {
                                togetherCoordinator.noteRemoteAction(event.request.participantId)
                                applyHostAddTrack(event.request.track, event.request.mode)
                            }
                        }

                        is moe.rukamori.archivetune.together.TogetherClientEvent.JoinDecision -> {
                            if (!event.decision.approved) {
                                scope.launch(SilentHandler) {
                                    togetherSessionState.value =
                                        moe.rukamori.archivetune.together.TogetherSessionState.Error(
                                            message = getString(R.string.not_allowed),
                                            recoverable = true,
                                        )
                                }
                                ioScope.launch(SilentHandler) { stopTogetherInternal() }
                            }
                        }

                        is moe.rukamori.archivetune.together.TogetherClientEvent.ServerIssue -> {
                            Timber.tag("Together").w("server issue (online) code=${event.code.orEmpty()} message=${event.message}")
                            when (event.code) {
                                "GUEST_CONTROL_DISABLED" -> {
                                    showTogetherNotice(event.message, key = "GUEST_CONTROL_DISABLED")
                                    val joined =
                                        togetherSessionState.value as? moe.rukamori.archivetune.together.TogetherSessionState.Joined
                                    if (joined?.role is moe.rukamori.archivetune.together.TogetherRole.Guest) {
                                        togetherPendingGuestControl = null
                                        togetherLastSentControlAction = null
                                        scope.launch(SilentHandler) { applyRemoteRoomState(joined.roomState, force = true) }
                                    }
                                }

                                "GUEST_ADD_DISABLED" -> {
                                    showTogetherNotice(event.message, key = "GUEST_ADD_DISABLED")
                                }

                                "HOST_OFFLINE" -> {
                                    showTogetherNotice(event.message, key = "HOST_OFFLINE")
                                }

                                else -> {
                                    scope.launch(SilentHandler) {
                                        togetherSessionState.value =
                                            moe.rukamori.archivetune.together.TogetherSessionState.Error(
                                                message = event.message,
                                                recoverable = true,
                                            )
                                    }
                                    ioScope.launch(SilentHandler) { stopTogetherInternal() }
                                }
                            }
                        }

                        is moe.rukamori.archivetune.together.TogetherClientEvent.HeartbeatPong -> {
                            val clock = togetherClock ?: return@collect
                            clock.onPong(
                                sentAtElapsedMs = event.pong.clientElapsedRealtimeMs,
                                receivedAtElapsedMs = event.receivedAtElapsedRealtimeMs,
                                serverElapsedMs = event.pong.serverElapsedRealtimeMs,
                            )
                        }

                        is moe.rukamori.archivetune.together.TogetherClientEvent.Error -> {
                            scope.launch(SilentHandler) {
                                togetherSessionState.value =
                                    moe.rukamori.archivetune.together.TogetherSessionState.Error(
                                        message = event.message,
                                        recoverable = true,
                                    )
                            }
                            ioScope.launch(SilentHandler) { stopTogetherInternal() }
                        }

                        moe.rukamori.archivetune.together.TogetherClientEvent.Disconnected -> {
                            val current = togetherSessionState.value
                            if (current is moe.rukamori.archivetune.together.TogetherSessionState.Idle) return@collect
                            scope.launch(SilentHandler) {
                                val currentState = togetherSessionState.value
                                togetherSessionState.value =
                                    moe.rukamori.archivetune.together.TogetherSessionState.Error(
                                        message =
                                            if (currentState is moe.rukamori.archivetune.together.TogetherSessionState.Joined &&
                                                currentState.role is moe.rukamori.archivetune.together.TogetherRole.Guest
                                            ) {
                                                getString(R.string.together_host_left_session)
                                            } else {
                                                getString(R.string.network_unavailable)
                                            },
                                        recoverable = true,
                                    )
                            }
                            ioScope.launch(SilentHandler) { stopTogetherInternal() }
                        }
                    }
                }
            }

        val wsUrl =
            moe.rukamori.archivetune.together.TogetherOnlineEndpoint.onlineWebSocketUrlOrNull(
                rawWsUrl = resolved.wsUrl,
                baseUrl = baseUrl,
            )
        if (wsUrl == null) {
            scope.launch(SilentHandler) {
                togetherSessionState.value =
                    moe.rukamori.archivetune.together.TogetherSessionState.Error(
                        message = getString(R.string.together_invalid_server_url),
                        recoverable = true,
                    )
            }
            ioScope.launch(SilentHandler) { stopTogetherInternal() }
            return@launch
        }

        client.connect(
            wsUrl = wsUrl,
            sessionId = resolved.sessionId,
            sessionKey = resolved.guestKey,
            displayName = displayName.trim().ifBlank { getString(R.string.together_role_guest) },
        )
    }
}

internal fun MusicService.leaveTogether() {
    ensureScopesActive()
    scope.launch(SilentHandler) {
        togetherSessionState.value = moe.rukamori.archivetune.together.TogetherSessionState.Idle
    }
    ioScope.launch(SilentHandler) { stopTogetherInternal() }
}

internal fun MusicService.updateTogetherSettings(settings: moe.rukamori.archivetune.together.TogetherRoomSettings) {
    val server = togetherServer
    val onlineHost = togetherOnlineHost
    if (server == null && onlineHost == null) return
    ioScope.launch(SilentHandler) {
        server?.updateSettings(settings)
        onlineHost?.updateSettings(settings)
    }
}

internal fun MusicService.approveTogetherParticipant(
    participantId: String,
    approved: Boolean,
) {
    val server = togetherServer
    val onlineHost = togetherOnlineHost
    if (server == null && onlineHost == null) return
    ioScope.launch(SilentHandler) {
        server?.approveParticipant(participantId, approved)
        onlineHost?.approveParticipant(participantId, approved)
    }
}

internal fun MusicService.kickTogetherParticipant(
    participantId: String,
    reason: String? = null,
) {
    val onlineHost = togetherOnlineHost ?: return
    ioScope.launch(SilentHandler) {
        onlineHost.kickParticipant(participantId, reason)
    }
}

internal fun MusicService.banTogetherParticipant(
    participantId: String,
    reason: String? = null,
) {
    val onlineHost = togetherOnlineHost ?: return
    ioScope.launch(SilentHandler) {
        onlineHost.banParticipant(participantId, reason)
    }
}

internal fun MusicService.transferTogetherHostOwnership(participantId: String) {
    val targetId = participantId.trim()
    if (targetId.isBlank() || targetId == togetherHostId || targetId == togetherSelfParticipantId) return
    val server = togetherServer
    val onlineHost = togetherOnlineHost
    val client = togetherClient
    val joined = togetherSessionState.value as? moe.rukamori.archivetune.together.TogetherSessionState.Joined
    ioScope.launch(SilentHandler) {
        when {
            server != null -> {
                server.transferHostOwnership(targetId)
            }

            onlineHost != null -> {
                onlineHost.transferHostOwnership(targetId)
            }

            joined?.role is moe.rukamori.archivetune.together.TogetherRole.Host && client != null -> {
                client.transferHostOwnership(joined.sessionId, targetId)
            }
        }
    }
}

internal fun MusicService.requestTogetherControl(action: moe.rukamori.archivetune.together.ControlAction) {
    val client =
        togetherClient ?: run {
            showTogetherNotice(getString(R.string.network_unavailable), key = "TOGETHER_CLIENT_MISSING")
            return
        }
    val state = togetherSessionState.value as? moe.rukamori.archivetune.together.TogetherSessionState.Joined ?: return
    if (state.role !is moe.rukamori.archivetune.together.TogetherRole.Guest) return
    if (!state.roomState.settings.allowGuestsToControlPlayback) {
        Timber.tag("Together").i("control blocked locally (disabled) action=${action::class.java.simpleName}")
        showTogetherNotice(getString(R.string.not_allowed), key = "GUEST_CONTROL_DISABLED_LOCAL")
        return
    }
    val now = android.os.SystemClock.elapsedRealtime()
    val lastAction = togetherLastSentControlAction
    val lastAt = togetherLastSentControlAtElapsedMs
    if (lastAction == action && now - lastAt < 350L) return
    togetherLastSentControlAction = action
    togetherLastSentControlAtElapsedMs = now

    val timeout = if (togetherIsOnlineSession) 5000L else 2000L
    togetherPendingGuestControl =
        when (action) {
            moe.rukamori.archivetune.together.ControlAction.Play -> {
                TogetherPendingGuestControl(desiredIsPlaying = true, requestedAtElapsedMs = now, expiresAtElapsedMs = now + timeout)
            }

            moe.rukamori.archivetune.together.ControlAction.Pause -> {
                TogetherPendingGuestControl(desiredIsPlaying = false, requestedAtElapsedMs = now, expiresAtElapsedMs = now + timeout)
            }

            is moe.rukamori.archivetune.together.ControlAction.SeekToIndex -> {
                TogetherPendingGuestControl(
                    desiredIndex = action.index.coerceAtLeast(0),
                    requestedAtElapsedMs = now,
                    expiresAtElapsedMs =
                        now + timeout,
                )
            }

            is moe.rukamori.archivetune.together.ControlAction.SeekToTrack -> {
                TogetherPendingGuestControl(
                    desiredTrackId = action.trackId.trim().ifBlank { null },
                    requestedAtElapsedMs = now,
                    expiresAtElapsedMs = now + timeout,
                )
            }

            else -> {
                togetherPendingGuestControl
            }
        }
    client.requestControl(state.sessionId, action)
}

internal fun MusicService.requestTogetherAddTrack(
    track: moe.rukamori.archivetune.together.TogetherTrack,
    mode: moe.rukamori.archivetune.together.AddTrackMode,
) {
    val client = togetherClient ?: return
    val state = togetherSessionState.value as? moe.rukamori.archivetune.together.TogetherSessionState.Joined ?: return
    if (state.role !is moe.rukamori.archivetune.together.TogetherRole.Guest) return
    if (!state.roomState.settings.allowGuestsToAddTracks) {
        Timber.tag("Together").i("add blocked locally (disabled) mode=$mode trackId=${track.id}")
        showTogetherNotice(getString(R.string.not_allowed), key = "GUEST_ADD_DISABLED_LOCAL")
        return
    }
    client.requestAddTrack(state.sessionId, track, mode)
}

internal suspend fun MusicService.handleTogetherHostEvent(
    event: moe.rukamori.archivetune.together.TogetherServerEvent,
    currentSettings: suspend () -> moe.rukamori.archivetune.together.TogetherRoomSettings,
) {
    when (event) {
        is moe.rukamori.archivetune.together.TogetherServerEvent.ControlRequested -> {
            val settings = currentSettings()
            if (!settings.allowGuestsToControlPlayback) return
            togetherCoordinator.noteRemoteAction(event.request.participantId)
            applyHostControl(event.request.action)
        }

        is moe.rukamori.archivetune.together.TogetherServerEvent.AddTrackRequested -> {
            val settings = currentSettings()
            if (!settings.allowGuestsToAddTracks) return
            togetherCoordinator.noteRemoteAction(event.request.participantId)
            applyHostAddTrack(event.request.track, event.request.mode)
        }

        is moe.rukamori.archivetune.together.TogetherServerEvent.ParticipantJoined -> {
            val participant = event.participant
            if (!participant.isHost && !participant.isPending) {
                togetherParticipantNames[participant.id] = participant.name
                showTogetherParticipantNotification(participant.name, joined = true)
            }
        }

        is moe.rukamori.archivetune.together.TogetherServerEvent.ParticipantLeft -> {
            val participantName =
                togetherParticipantNames.remove(event.participantId)
                    ?: return
            showTogetherParticipantNotification(participantName, joined = false)
        }

        is moe.rukamori.archivetune.together.TogetherServerEvent.HostTransferred -> {
            handleTogetherHostTransferred(event.participantId)
        }

        is moe.rukamori.archivetune.together.TogetherServerEvent.RoomStateReceived -> {
            if (event.state.hostId != togetherHostId) {
                togetherSelfParticipantId = togetherHostId
                applyRemoteRoomState(event.state, force = true)
            }
        }

        is moe.rukamori.archivetune.together.TogetherServerEvent.Error -> {
            val current = togetherSessionState.value
            if (current is moe.rukamori.archivetune.together.TogetherSessionState.Idle) return
            togetherSessionState.value =
                moe.rukamori.archivetune.together.TogetherSessionState.Error(
                    message = event.message,
                    recoverable = true,
                )
            ioScope.launch(SilentHandler) { stopTogetherInternal() }
        }

        else -> {
            Unit
        }
    }
}

internal fun MusicService.markTogetherHostParticipant(
    state: moe.rukamori.archivetune.together.TogetherRoomState,
    hostId: String,
): moe.rukamori.archivetune.together.TogetherRoomState =
    state.copy(
        hostId = hostId,
        participants =
            state.participants.map { participant ->
                participant.copy(isHost = participant.id == hostId)
            },
    )

internal fun MusicService.handleTogetherHostTransferred(participantId: String) {
    togetherAuthorityParticipantId = participantId
    if (participantId != togetherHostId) {
        togetherSelfParticipantId = togetherHostId
    }
    scope.launch(SilentHandler) {
        when (val current = togetherSessionState.value) {
            is moe.rukamori.archivetune.together.TogetherSessionState.Hosting -> {
                val roomState = current.roomState?.let { markTogetherHostParticipant(it, participantId) }
                togetherSessionState.value =
                    moe.rukamori.archivetune.together.TogetherSessionState.Joined(
                        role =
                            if (participantId == togetherHostId) {
                                moe.rukamori.archivetune.together.TogetherRole.Host
                            } else {
                                moe.rukamori.archivetune.together.TogetherRole.Guest
                            },
                        sessionId = current.sessionId,
                        selfParticipantId = togetherHostId,
                        roomState =
                            roomState
                                ?: moe.rukamori.archivetune.together.TogetherRoomState(
                                    sessionId = current.sessionId,
                                    hostId = participantId,
                                ),
                    )
            }

            is moe.rukamori.archivetune.together.TogetherSessionState.HostingOnline -> {
                val roomState = current.roomState?.let { markTogetherHostParticipant(it, participantId) }
                togetherSessionState.value =
                    moe.rukamori.archivetune.together.TogetherSessionState.Joined(
                        role =
                            if (participantId == togetherHostId) {
                                moe.rukamori.archivetune.together.TogetherRole.Host
                            } else {
                                moe.rukamori.archivetune.together.TogetherRole.Guest
                            },
                        sessionId = current.sessionId,
                        selfParticipantId = togetherHostId,
                        roomState =
                            roomState
                                ?: moe.rukamori.archivetune.together.TogetherRoomState(
                                    sessionId = current.sessionId,
                                    hostId = participantId,
                                ),
                    )
            }

            is moe.rukamori.archivetune.together.TogetherSessionState.Joined -> {
                togetherSessionState.value =
                    current.copy(
                        role =
                            if (current.selfParticipantId == participantId) {
                                moe.rukamori.archivetune.together.TogetherRole.Host
                            } else {
                                moe.rukamori.archivetune.together.TogetherRole.Guest
                            },
                        roomState = markTogetherHostParticipant(current.roomState, participantId),
                    )
            }

            else -> {
                Unit
            }
        }
    }
}

internal fun MusicService.handleTogetherClientHostTransferred(transfer: moe.rukamori.archivetune.together.HostTransferred) {
    val participantId = transfer.participantId
    handleTogetherHostTransferred(participantId)
    val client = togetherClient ?: return
    if (participantId != togetherSelfParticipantId) return
    startTogetherAuthorityBroadcast(transfer.sessionId, participantId, client)
}

internal fun MusicService.startTogetherAuthorityBroadcast(
    sessionId: String,
    participantId: String,
    client: moe.rukamori.archivetune.together.TogetherClient,
) {
    togetherBroadcastJob?.cancel()
    togetherBroadcastJob =
        ioScope.launch(SilentHandler) {
            var lastRevision = -1L
            var lastBroadcastAtElapsedMs = 0L
            while (togetherClient === client && togetherAuthorityParticipantId == participantId) {
                val state = buildTogetherRoomState(sessionId = sessionId, hostId = participantId)
                val nowElapsed = SystemClock.elapsedRealtime()
                val due =
                    state.revision != lastRevision ||
                        nowElapsed - lastBroadcastAtElapsedMs >= TogetherPlaybackSync.IdleBroadcastIntervalMs
                if (due) {
                    client.sendRoomState(state)
                    lastRevision = state.revision
                    lastBroadcastAtElapsedMs = nowElapsed
                }
                kotlinx.coroutines.delay(TogetherPlaybackSync.HostPollIntervalMs)
            }
        }
}

internal fun MusicService.startTogetherHeartbeat(
    sessionId: String,
    client: moe.rukamori.archivetune.together.TogetherClient,
) {
    togetherHeartbeatJob?.cancel()
    togetherHeartbeatJob =
        ioScope.launch(SilentHandler) {
            var pingId = 0L
            while (togetherClient === client) {
                val now = android.os.SystemClock.elapsedRealtime()
                client.sendHeartbeat(sessionId = sessionId, pingId = pingId++, clientElapsedRealtimeMs = now)
                kotlinx.coroutines.delay(2000)
            }
        }
}

internal fun MusicService.resetTogetherGuestSyncTracking() {
    togetherLastRevision = -1L
    togetherLastHostId = ""
    togetherLastSentAtServerMs = 0L
    togetherHostOffline = false
    togetherLocalQueueBaseIndex = -1
    togetherLocalQueueKeys = emptyList()
}

internal suspend fun MusicService.stopTogetherInternal() {
    togetherBroadcastJob?.cancel()
    togetherBroadcastJob = null

    togetherOnlineConnectJob?.cancel()
    togetherOnlineConnectJob = null

    togetherClientEventsJob?.cancel()
    togetherClientEventsJob = null

    togetherRoomStateJob?.cancel()
    togetherRoomStateJob = null

    togetherHeartbeatJob?.cancel()
    togetherHeartbeatJob = null

    togetherClock = null
    togetherHostRevisionTracker = null
    togetherSelfParticipantId = null
    togetherAuthorityParticipantId = null
    togetherParticipantNames.clear()
    togetherLastAppliedQueueHash = null
    togetherIsOnlineSession = false
    togetherApplyingRemote = false
    togetherSuppressEchoUntilElapsedMs = 0L
    togetherLastAppliedRoomStateSentAtElapsedMs = 0L
    togetherLastRemoteAppliedPlayWhenReady = null
    togetherLastRemoteAppliedIndex = -1
    togetherLastSentControlAtElapsedMs = 0L
    togetherLastSentControlAction = null
    togetherPendingGuestControl = null
    resetTogetherGuestSyncTracking()

    try {
        togetherClient?.leave()
    } catch (_: Exception) {
    }
    togetherClient = null

    try {
        togetherOnlineHost?.leave()
    } catch (_: Exception) {
    }
    togetherOnlineHost = null

    try {
        togetherServer?.stop()
    } catch (_: Exception) {
    }
    togetherServer = null
}

internal fun moe.rukamori.archivetune.together.TogetherTrack.toMediaMetadata(): re.muwmix.yuma.models.MediaMetadata =
    re.muwmix.yuma.models.MediaMetadata(
        // Wire ids may be bare Spotify ids (Spicetify host), `spotify:<id>`
        // (Android host) or YouTube ids; map Spotify tracks onto the local
        // placeholder form so MusicServicePlayback resolves them to YouTube
        // instead of treating the raw id as a video id.
        id = TogetherTrackIds.localMediaId(id),
        title = title,
        artists =
            artists.map { name ->
                re.muwmix.yuma.models.MediaMetadata
                    .Artist(id = null, name = name)
            },
        duration = durationSec,
        thumbnailUrl = thumbnailUrl,
        album = null,
        setVideoId = null,
        explicit = false,
        liked = false,
        likedDate = null,
        inLibrary = null,
    )

internal fun MusicService.getLocalIpv4Address(): String? =
    runCatching {
        java.net.NetworkInterface
            .getNetworkInterfaces()
            .toList()
            .asSequence()
            .filter { it.isUp && !it.isLoopback }
            .flatMap { it.inetAddresses.toList().asSequence() }
            .filterIsInstance<java.net.Inet4Address>()
            .map { it.hostAddress }
            .firstOrNull { it?.isNotBlank() == true && it != "127.0.0.1" }
    }.getOrNull()
