/*
 * YumaPlayer (2026) | Modified work by MuwMix
 * ArchiveTune (2026) | Original work by © Rukamori
 * GPL-3.0 License | Contributors: see git history
 */

package moe.rukamori.archivetune.desktop.session

import kotlinx.coroutines.launch
import moe.rukamori.archivetune.together.DefaultElapsedRealtimeMs
import moe.rukamori.archivetune.together.TogetherClient
import moe.rukamori.archivetune.together.TogetherClientEvent
import moe.rukamori.archivetune.together.TogetherOnlineHost
import moe.rukamori.archivetune.together.TogetherParticipant
import moe.rukamori.archivetune.together.TogetherPlaybackSync
import moe.rukamori.archivetune.together.TogetherRole
import moe.rukamori.archivetune.together.TogetherRoomState
import moe.rukamori.archivetune.together.TogetherServerEvent
import moe.rukamori.archivetune.together.TogetherSessionState

/**
 * Protocol-event translation for [RelaySessionController]. Split out of the controller
 * file for size (SRP: the controller owns lifecycle, this file owns event semantics);
 * both live in the same module and share the controller's internal state.
 *
 * Semantics mirror `MusicServiceTogether.kt` (handleTogetherHostEvent and the guest
 * client-event collectors) minus playback application, which arrives in Phase 3.
 */

// --- Host (TogetherServerEvent) ---

/** Runs in a fresh coroutine per event (launched from [TogetherOnlineHost.onEvent]). */
internal suspend fun RelaySessionController.handleHostEvent(
    event: TogetherServerEvent,
    host: TogetherOnlineHost,
) {
    if (onlineHost !== host) return

    when (event) {
        is TogetherServerEvent.JoinRequested -> {
            participantNames[event.participant.id] = event.participant.name
            setNotice("${event.participant.name} wants to join this session.")
            refreshHostView(host)
        }

        is TogetherServerEvent.ParticipantJoined -> {
            participantNames[event.participant.id] = event.participant.name
            setNotice("${event.participant.name} joined the session.")
            refreshHostView(host)
        }

        is TogetherServerEvent.ParticipantLeft -> {
            val name = participantNames.remove(event.participantId) ?: "A participant"
            setNotice("$name left the session.")
            refreshHostView(host)
        }

        is TogetherServerEvent.ControlRequested -> {
            if (host.currentSettings().allowGuestsToControlPlayback) {
                setNotice("${participantLabel(event.request.participantId)} requested playback control.")
            }
        }

        is TogetherServerEvent.AddTrackRequested -> {
            if (host.currentSettings().allowGuestsToAddTracks) {
                setNotice("${participantLabel(event.request.participantId)} requested to add a track.")
            }
        }

        is TogetherServerEvent.RoomStateReceived -> {
            // The relay forwards room state to every participant; states authored with the
            // canonical host id are our own echoes (skip, like Android), anything else
            // comes from a transferred authority and must be displayed.
            if (event.state.hostId != RelaySessionController.HostParticipantId) {
                applyRoomState(event.state)
            }
        }

        is TogetherServerEvent.HostTransferred -> {
            authorityParticipantId = event.participantId
            val message =
                if (event.participantId == RelaySessionController.HostParticipantId) {
                    "You are the host again."
                } else {
                    "Host role transferred to ${participantLabel(event.participantId)}."
                }
            setNotice(message)
            refreshHostView(host)
        }

        is TogetherServerEvent.Error -> {
            if (sessionState() is TogetherSessionState.Idle) return
            fail(event.message)
            stopInternal()
        }
    }
}

/** Re-reads the authoritative host snapshot (participants/settings) into the UI flows. */
private suspend fun RelaySessionController.refreshHostView(host: TogetherOnlineHost) {
    val participants = host.currentParticipants()
    participants.forEach { participantNames[it.id] = it.name }
    val settings = host.currentSettings()
    val merged = roomStateValue()?.copy(participants = participants, settings = settings)
    if (merged != null) applyRoomState(merged)
    val current = sessionState()
    if (current is TogetherSessionState.HostingOnline) {
        setSessionState(current.copy(settings = settings, roomState = merged ?: current.roomState))
    }
}

// --- Guest (TogetherClientEvent) ---

/**
 * Runs inline inside the client's event collector, preserving arrival order.
 * Terminal paths must launch outward ([launchGuestTerminal]) so teardown never
 * cancel-joins the collector it is running in.
 */
internal suspend fun RelaySessionController.handleGuestEvent(
    event: TogetherClientEvent,
    source: TogetherClient,
) {
    if (client !== source) return

    when (event) {
        is TogetherClientEvent.Welcome -> {
            selfParticipantId = event.welcome.participantId
            val sessionId = currentSessionId ?: event.welcome.sessionId
            if (sessionState() is TogetherSessionState.JoiningOnline) {
                val self =
                    TogetherParticipant(
                        id = event.welcome.participantId,
                        name = guestDisplayName,
                        isHost = false,
                        isPending = event.welcome.isPending,
                        isConnected = true,
                    )
                val initial =
                    TogetherRoomState(
                        sessionId = sessionId,
                        hostId = RelaySessionController.HostParticipantId,
                        participants = listOf(self),
                        settings = event.welcome.settings,
                        sentAtElapsedRealtimeMs = DefaultElapsedRealtimeMs(),
                    )
                setSessionState(
                    TogetherSessionState.Joined(
                        role = TogetherRole.Guest,
                        sessionId = sessionId,
                        selfParticipantId = event.welcome.participantId,
                        roomState = initial,
                    ),
                )
                applyRoomState(initial)
            }
            startHeartbeat(sessionId, source)
        }

        is TogetherClientEvent.HostOffline -> {
            hostOffline = true
            val seconds = ((event.graceMs + 999L) / 1000L).coerceAtLeast(1L)
            setNotice("Host connection lost — continuing for up to ${seconds}s.")
        }

        is TogetherClientEvent.HostOnline -> {
            hostOffline = false
            setNotice("Host reconnected.")
        }

        is TogetherClientEvent.Reconnecting -> {
            if (!hostOffline) setNotice("Reconnecting to relay…")
        }

        is TogetherClientEvent.JoinDecision -> {
            if (!event.decision.approved) launchGuestTerminal(source, RelayMessages.NotAllowed)
        }

        is TogetherClientEvent.HostTransferred -> {
            val newHostId = event.transfer.participantId
            authorityParticipantId = newHostId
            val state = roomStateValue() ?: return
            val updated =
                state.copy(
                    hostId = newHostId,
                    participants = state.participants.map { it.copy(isHost = it.id == newHostId) },
                )
            applyRoomState(updated)
            val current = sessionState()
            if (current is TogetherSessionState.Joined) {
                setSessionState(current.copy(roomState = updated))
            }
            val message =
                if (newHostId == selfParticipantId) {
                    "You are now the host."
                } else {
                    "Host role transferred to ${participantLabel(newHostId)}."
                }
            setNotice(message)
        }

        is TogetherClientEvent.ControlRequested -> {
            setNotice("${participantLabel(event.request.participantId)} requested playback control.")
        }

        is TogetherClientEvent.AddTrackRequested -> {
            setNotice("${participantLabel(event.request.participantId)} requested to add a track.")
        }

        is TogetherClientEvent.ServerIssue ->
            when (event.code) {
                "GUEST_CONTROL_DISABLED", "GUEST_ADD_DISABLED", "HOST_OFFLINE" ->
                    setNotice(event.message)

                else -> launchGuestTerminal(source, event.message)
            }

        is TogetherClientEvent.Error -> launchGuestTerminal(source, event.message)

        TogetherClientEvent.Disconnected -> {
            val current = sessionState()
            if (current is TogetherSessionState.Idle) return
            val message =
                if (current is TogetherSessionState.Joined &&
                    current.role is TogetherRole.Guest
                ) {
                    RelayMessages.HostLeft
                } else {
                    RelayMessages.NetworkUnavailable
                }
            launchGuestTerminal(source, message)
        }

        is TogetherClientEvent.HeartbeatPong ->
            clock?.onPong(
                sentAtElapsedMs = event.pong.clientElapsedRealtimeMs,
                receivedAtElapsedMs = event.receivedAtElapsedRealtimeMs,
                serverElapsedMs = event.pong.serverElapsedRealtimeMs,
            )
    }
}

/** V2 ordering + latest-wins application of a guest room state (from [TogetherClient.roomState]). */
internal suspend fun RelaySessionController.handleGuestRoomState(state: TogetherRoomState) {
    val stale =
        TogetherPlaybackSync.isStaleState(
            state = state,
            lastRevision = guestLastRevision,
            lastHostId = guestLastHostId,
            lastSentAtServerMs = guestLastSentAtServerMs,
            lastSentAtElapsedRealtimeMs = guestLastAppliedSentAtMs,
        )
    if (stale) return
    val revision = state.revision
    if (revision > 0L) {
        if (revision > guestLastRevision || state.hostId != guestLastHostId) {
            guestLastRevision = revision
            guestLastSentAtServerMs = state.sentAtServerMs
        } else if (revision == guestLastRevision) {
            guestLastSentAtServerMs = maxOf(guestLastSentAtServerMs, state.sentAtServerMs)
        }
    } else {
        guestLastRevision = 0L
        guestLastSentAtServerMs = 0L
    }
    guestLastHostId = state.hostId
    guestLastAppliedSentAtMs = maxOf(guestLastAppliedSentAtMs, state.sentAtElapsedRealtimeMs)
    applyRoomState(state)
    val current = sessionState()
    if (current is TogetherSessionState.Joined) {
        setSessionState(current.copy(roomState = state))
    }
}

/**
 * Terminal guest failures tear the session down from a fresh coroutine: the collector
 * that called us must not cancel-join itself, and the identity check drops events that
 * raced a teardown or a newer session.
 */
private fun RelaySessionController.launchGuestTerminal(
    source: TogetherClient,
    message: String,
) {
    scope.launch {
        if (client === source) {
            fail(message)
            stopInternal()
        }
    }
}

/** Best-effort display name: host snapshot first, then the room state, then a generic label. */
private fun RelaySessionController.participantLabel(participantId: String): String =
    participantNames[participantId]
        ?: roomStateValue()?.participants?.firstOrNull { it.id == participantId }?.name
        ?: "A guest"
