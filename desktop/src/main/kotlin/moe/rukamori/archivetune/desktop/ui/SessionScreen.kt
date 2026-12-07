/*
 * YumaPlayer (2026) | Modified work by MuwMix
 * ArchiveTune (2026) | Original work by © Rukamori
 * GPL-3.0 License | Contributors: see git history
 */

package moe.rukamori.archivetune.desktop.ui

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Card
import androidx.compose.material3.LinearProgressIndicator
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalClipboardManager
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import kotlinx.coroutines.launch
import moe.rukamori.archivetune.desktop.session.RelayConnection
import moe.rukamori.archivetune.desktop.session.RelaySessionController
import moe.rukamori.archivetune.together.TogetherRole
import moe.rukamori.archivetune.together.TogetherRoomState
import moe.rukamori.archivetune.together.TogetherSessionState

/**
 * Live session view: header (status + leave), then the body matching the lifecycle
 * state — setup progress, host controls, or the participant/guest view.
 */
@Composable
fun SessionScreen(
    controller: RelaySessionController,
    state: TogetherSessionState,
) {
    val roomState by controller.roomState.collectAsState()
    val connection by controller.connection.collectAsState()

    Column(
        modifier = Modifier.fillMaxSize().padding(24.dp).verticalScroll(rememberScrollState()),
        verticalArrangement = Arrangement.spacedBy(16.dp),
    ) {
        Row(
            modifier = Modifier.fillMaxWidth(),
            horizontalArrangement = Arrangement.SpaceBetween,
            verticalAlignment = Alignment.CenterVertically,
        ) {
            Text(text = headerFor(state), style = MaterialTheme.typography.headlineSmall)
            Row(
                horizontalArrangement = Arrangement.spacedBy(12.dp),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                ConnectionChip(connection = connection, state = state)
                OutlinedButton(onClick = controller::leaveSession) { Text("Leave") }
            }
        }

        when (state) {
            is TogetherSessionState.HostingOnline ->
                HostSessionBody(controller = controller, state = state, roomState = roomState)

            is TogetherSessionState.JoiningOnline ->
                JoiningBody(state = state, controller = controller)

            is TogetherSessionState.Joined ->
                ParticipantBody(state = state, roomState = roomState)

            else -> {
                // LAN-only states (Hosting/Joining) are never produced on desktop; Idle and
                // Error route to the home screen. This is a defensive fallback, not a path.
                Text(
                    text = "This session type is not available on desktop.",
                    style = MaterialTheme.typography.bodyLarge,
                    textAlign = TextAlign.Center,
                )
                OutlinedButton(onClick = controller::leaveSession) { Text("Back") }
            }
        }
    }
}

@Composable
private fun ConnectionChip(
    connection: RelayConnection,
    state: TogetherSessionState,
) {
    val text =
        when {
            connection is RelayConnection.Retrying ->
                "Reconnecting — attempt ${connection.attempt}"

            state is TogetherSessionState.JoiningOnline -> "Connecting…"
            state is TogetherSessionState.HostingOnline ||
                state is TogetherSessionState.Joined -> "Live"

            else -> "Working…"
        }
    val color =
        when {
            connection is RelayConnection.Retrying -> MaterialTheme.colorScheme.error
            text == "Live" -> MaterialTheme.colorScheme.primary
            else -> MaterialTheme.colorScheme.onSurfaceVariant
        }
    Text(text = text, color = color, style = MaterialTheme.typography.labelMedium)
}

@Composable
private fun JoiningBody(
    state: TogetherSessionState.JoiningOnline,
    controller: RelaySessionController,
) {
    Column(verticalArrangement = Arrangement.spacedBy(12.dp)) {
        Text(text = "Connecting to session ${state.code}…", style = MaterialTheme.typography.titleMedium)
        LinearProgressIndicator(modifier = Modifier.fillMaxWidth())
        Text(
            text = "If the room requires approval you will appear as pending until the host accepts.",
            style = MaterialTheme.typography.bodySmall,
            color = MaterialTheme.colorScheme.onSurfaceVariant,
        )
        OutlinedButton(onClick = controller::leaveSession) { Text("Cancel") }
    }
}

@Composable
private fun HostSessionBody(
    controller: RelaySessionController,
    state: TogetherSessionState.HostingOnline,
    roomState: TogetherRoomState?,
) {
    val clipboard = LocalClipboardManager.current
    val scope = rememberCoroutineScope()

    Card(modifier = Modifier.fillMaxWidth()) {
        Column(
            modifier = Modifier.padding(16.dp),
            verticalArrangement = Arrangement.spacedBy(8.dp),
        ) {
            Text(
                text = "Session code",
                style = MaterialTheme.typography.labelMedium,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
            )
            Row(
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(12.dp),
            ) {
                Text(
                    text = state.code,
                    modifier = Modifier.weight(1f),
                    style = MaterialTheme.typography.headlineMedium,
                    fontWeight = FontWeight.Bold,
                    letterSpacing = 4.sp,
                )
                OutlinedButton(onClick = { clipboard.setText(AnnotatedString(state.code)) }) {
                    Text("Copy")
                }
            }
            Text(
                text = "Friends enter this code in their Join card.",
                style = MaterialTheme.typography.bodySmall,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
            )
        }
    }

    ParticipantsCard(
        participants = roomState?.participants ?: state.roomState?.participants.orEmpty(),
        selfParticipantId = RelaySessionController.HostParticipantId,
        pendingActions = { participant, approved ->
            scope.launch { controller.approveParticipant(participant.id, approved) }
        },
    )

    RoomStatusCard(roomState = roomState)

    RoomSettingsCard(
        settings = state.settings,
        editable = true,
        onSettingsChange = { newSettings ->
            scope.launch { controller.updateRoomSettings(newSettings) }
        },
    )
}

@Composable
private fun ParticipantBody(
    state: TogetherSessionState.Joined,
    roomState: TogetherRoomState?,
) {
    val participants = roomState?.participants ?: state.roomState.participants
    ParticipantsCard(
        participants = participants,
        selfParticipantId = state.selfParticipantId,
        pendingActions = null,
    )

    val selfPending = participants.any { it.id == state.selfParticipantId && it.isPending }
    if (selfPending) {
        Text(
            text = "Waiting for the host to approve you…",
            style = MaterialTheme.typography.bodyMedium,
            color = MaterialTheme.colorScheme.tertiary,
        )
    }

    RoomStatusCard(roomState = roomState)

    RoomSettingsCard(
        settings = roomState?.settings ?: state.roomState.settings,
        editable = false,
        onSettingsChange = null,
    )
}

private fun headerFor(state: TogetherSessionState): String =
    when (state) {
        is TogetherSessionState.HostingOnline -> "Hosting a session"
        is TogetherSessionState.JoiningOnline -> "Joining a session"
        is TogetherSessionState.Joined ->
            if (state.role is TogetherRole.Host) "Hosting a session" else "In a session"

        else -> "Music Together"
    }
