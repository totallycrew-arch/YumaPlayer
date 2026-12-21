/*
 * YumaPlayer (2026) | Modified work by MuwMix
 * ArchiveTune (2026) | Original work by © Rukamori
 * GPL-3.0 License | Contributors: see git history
 */

package moe.rukamori.archivetune.desktop.session

import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import moe.rukamori.archivetune.together.DefaultElapsedRealtimeMs
import moe.rukamori.archivetune.together.TogetherClient
import moe.rukamori.archivetune.together.TogetherHostRevisionTracker
import moe.rukamori.archivetune.together.TogetherOnlineHost
import moe.rukamori.archivetune.together.TogetherPlaybackSample
import moe.rukamori.archivetune.together.TogetherPlaybackSync
import moe.rukamori.archivetune.together.TogetherRoomState
import moe.rukamori.archivetune.together.TogetherSessionState

/**
 * Long-running transport loops for [RelaySessionController] — host socket reconnect,
 * room-state broadcast, and guest heartbeat. Split out for size (SRP: the controller
 * owns lifecycle and state, this file owns the loops); both live in the same module
 * and share the controller's internal state.
 *
 * The loops exit when their identity guard (`onlineHost === host` / `client === source`)
 * fails, i.e. when the controller tears down or a newer session replaces them.
 */

/**
 * Host socket connect/reconnect. Desktop owns the reconnect policy
 * (`TogetherOnlineHost.connect` returns failures to the caller): unlike the Android
 * service there is no battery-driven give-up window — retries use capped backoff
 * (1s → 30s) until the user leaves, so a laptop sleep never silently kills the room.
 */
internal fun RelaySessionController.startConnectLoop(
    host: TogetherOnlineHost,
    wsUrl: String,
) {
    connectJob?.cancel()
    connectJob =
        scope.launch {
            var attempt = 0
            var retryDelayMs = RelaySessionController.InitialRetryDelayMs
            while (onlineHost === host) {
                setConnection(RelayConnection.Busy)
                val failure = host.connect(wsUrl)
                if (onlineHost !== host) return@launch
                if (failure == null) {
                    // An established session ended — reset backoff so the next drop
                    // starts fresh instead of inheriting the previous ladder.
                    retryDelayMs = RelaySessionController.InitialRetryDelayMs
                } else {
                    log.w("TogetherDebug", "online host connect attempt failed", failure)
                }
                attempt++
                setConnection(RelayConnection.Retrying(attempt))
                delay(retryDelayMs)
                retryDelayMs = (retryDelayMs * 2).coerceAtMost(RelaySessionController.MaxRetryDelayMs)
            }
        }
}

/**
 * Host room-state broadcast (the relay does NOT echo room state back to its author,
 * so this loop is also how the host's own view stays fresh — `TOGETHER_SELF_HOSTING.md`).
 * Skipped while a transferred host holds authority.
 */
internal fun RelaySessionController.startBroadcastLoop(
    host: TogetherOnlineHost,
    sessionId: String,
) {
    broadcastJob?.cancel()
    broadcastJob =
        scope.launch {
            val tracker = hostRevisionTracker ?: TogetherHostRevisionTracker().also { hostRevisionTracker = it }
            var lastRevision = -1L
            var lastSignature = ""
            var lastBroadcastAtMs = 0L
            while (onlineHost === host) {
                if (authorityParticipantId == RelaySessionController.HostParticipantId) {
                    val now = DefaultElapsedRealtimeMs()
                    // Desktop has no playback engine yet: the sample is static, so
                    // only the first state bumps the revision and later ticks are
                    // idle progress heartbeats.
                    val revision =
                        tracker.observe(
                            TogetherPlaybackSample(
                                anchorKey = "",
                                isPlaying = false,
                                repeatMode = 0,
                                shuffleEnabled = false,
                                queueSignature = "",
                                positionMs = 0L,
                            ),
                            now,
                        )
                    val skeleton =
                        TogetherRoomState(
                            sessionId = sessionId,
                            hostId = RelaySessionController.HostParticipantId,
                            sentAtElapsedRealtimeMs = now,
                            revision = revision,
                            sentAtServerMs = host.serverTimeNowMs() ?: 0L,
                        )
                    val settings = host.currentSettings()
                    val participants = host.currentParticipants()
                    val signature =
                        settings.toString() +
                            participants.joinToString("|") {
                                "${it.id}:${it.name}:${it.isHost}:${it.isPending}:${it.isConnected}"
                            }
                    val due =
                        revision != lastRevision ||
                            signature != lastSignature ||
                            now - lastBroadcastAtMs >= TogetherPlaybackSync.IdleBroadcastIntervalMs
                    if (due) {
                        host.broadcastRoomState(skeleton)
                        lastRevision = revision
                        lastSignature = signature
                        lastBroadcastAtMs = now
                        participants.forEach { participantNames[it.id] = it.name }
                        val merged = skeleton.copy(participants = participants, settings = settings)
                        applyRoomState(merged)
                        val current = sessionState()
                        if (current is TogetherSessionState.HostingOnline &&
                            current.sessionId == sessionId
                        ) {
                            setSessionState(current.copy(settings = settings, roomState = merged))
                        }
                    }
                }
                delay(TogetherPlaybackSync.HostPollIntervalMs)
            }
        }
}

/** Guest clock-sync heartbeat; started on Welcome and stopped by teardown. */
internal fun RelaySessionController.startHeartbeat(
    sessionId: String,
    source: TogetherClient,
) {
    heartbeatJob?.cancel()
    heartbeatJob =
        scope.launch {
            var pingId = 0L
            while (client === source) {
                source.sendHeartbeat(
                    sessionId = sessionId,
                    pingId = pingId++,
                    clientElapsedRealtimeMs = DefaultElapsedRealtimeMs(),
                )
                delay(RelaySessionController.HeartbeatIntervalMs)
            }
        }
}
