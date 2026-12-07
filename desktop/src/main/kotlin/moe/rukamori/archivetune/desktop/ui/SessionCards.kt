/*
 * YumaPlayer (2026) | Modified work by MuwMix
 * ArchiveTune (2026) | Original work by © Rukamori
 * GPL-3.0 License | Contributors: see git history
 */

package moe.rukamori.archivetune.desktop.ui

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.material3.Badge
import androidx.compose.material3.Card
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import moe.rukamori.archivetune.together.TogetherParticipant
import moe.rukamori.archivetune.together.TogetherRoomSettings
import moe.rukamori.archivetune.together.TogetherRoomState

/** Participants list with host-side approve/deny actions for pending joiners. */
@Composable
fun ParticipantsCard(
    participants: List<TogetherParticipant>,
    selfParticipantId: String?,
    pendingActions: ((TogetherParticipant, Boolean) -> Unit)?,
    modifier: Modifier = Modifier,
) {
    Card(modifier = modifier.fillMaxWidth()) {
        Column {
            Text(
                text = "Participants",
                style = MaterialTheme.typography.titleMedium,
                modifier = Modifier.padding(start = 16.dp, top = 16.dp, end = 16.dp, bottom = 4.dp),
            )
            if (participants.isEmpty()) {
                Text(
                    text = "Waiting for someone to join…",
                    style = MaterialTheme.typography.bodyMedium,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                    modifier = Modifier.padding(16.dp),
                )
            }
            participants.forEach { participant ->
                ParticipantRow(
                    participant = participant,
                    isSelf = participant.id == selfParticipantId,
                    onApprove = pendingActions?.let { actions -> { actions(participant, true) } },
                    onDeny = pendingActions?.let { actions -> { actions(participant, false) } },
                )
            }
        }
    }
}

@Composable
private fun ParticipantRow(
    participant: TogetherParticipant,
    isSelf: Boolean,
    onApprove: (() -> Unit)?,
    onDeny: (() -> Unit)?,
) {
    Row(
        modifier = Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 6.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(8.dp),
    ) {
        Column(modifier = Modifier.weight(1f)) {
            Row(
                horizontalArrangement = Arrangement.spacedBy(6.dp),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                Text(
                    text = participant.name + if (isSelf) " (you)" else "",
                    style = MaterialTheme.typography.bodyLarge,
                    fontWeight = if (participant.isHost) FontWeight.SemiBold else FontWeight.Normal,
                )
                if (participant.isConnected) {
                    Text(
                        text = "online",
                        style = MaterialTheme.typography.labelSmall,
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                    )
                }
            }
            if (participant.isPending) {
                Text(
                    text = "waiting for host approval",
                    style = MaterialTheme.typography.bodySmall,
                    color = MaterialTheme.colorScheme.tertiary,
                )
            }
        }
        if (participant.isHost) {
            Badge { Text("host") }
        }
        if (participant.isPending && onApprove != null && onDeny != null) {
            TextButton(onClick = onApprove) { Text("Approve") }
            TextButton(onClick = onDeny) { Text("Deny") }
        }
    }
}

/** Current track / playback summary — the room state is live even before the player exists. */
@Composable
fun RoomStatusCard(
    roomState: TogetherRoomState?,
    modifier: Modifier = Modifier,
) {
    Card(modifier = modifier.fillMaxWidth()) {
        Column(
            modifier = Modifier.padding(16.dp),
            verticalArrangement = Arrangement.spacedBy(6.dp),
        ) {
            Text(text = "Room", style = MaterialTheme.typography.titleMedium)
            val track = roomState?.queue?.getOrNull(roomState.currentIndex)
            if (track == null) {
                Text(
                    text = "Nothing is playing yet.",
                    style = MaterialTheme.typography.bodyLarge,
                )
                Text(
                    text = "The player engine arrives in a later phase — participants and room state are live now.",
                    style = MaterialTheme.typography.bodySmall,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                )
            } else {
                Text(text = track.title, style = MaterialTheme.typography.titleMedium)
                if (track.artists.isNotEmpty()) {
                    Text(
                        text = track.artists.joinToString(", "),
                        style = MaterialTheme.typography.bodyMedium,
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                    )
                }
                val phase = if (roomState.isPlaying) "Playing" else "Paused"
                val position =
                    if (track.durationSec > 0) {
                        "$phase · ${formatPosition(roomState.positionMs)} / " +
                            formatPosition(track.durationSec * 1000L)
                    } else {
                        "$phase · ${formatPosition(roomState.positionMs)}"
                    }
                Text(
                    text = position,
                    style = MaterialTheme.typography.bodySmall,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                )
            }
            val queueSize = roomState?.queue?.size ?: 0
            if (queueSize > 0) {
                Text(
                    text = "Queue: $queueSize tracks",
                    style = MaterialTheme.typography.bodySmall,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                )
            }
        }
    }
}

/** Room settings — editable by the host, read-only (disabled checkboxes) for guests. */
@Composable
fun RoomSettingsCard(
    settings: TogetherRoomSettings,
    editable: Boolean,
    onSettingsChange: ((TogetherRoomSettings) -> Unit)?,
    modifier: Modifier = Modifier,
) {
    Card(modifier = modifier.fillMaxWidth()) {
        Column(
            modifier = Modifier.padding(16.dp),
            verticalArrangement = Arrangement.spacedBy(4.dp),
        ) {
            Text(
                text = "Room settings",
                style = MaterialTheme.typography.titleMedium,
                modifier = Modifier.padding(bottom = 4.dp),
            )
            CheckboxRow(
                label = "Guests can add tracks",
                checked = settings.allowGuestsToAddTracks,
                onCheckedChange = { checked ->
                    onSettingsChange?.invoke(settings.copy(allowGuestsToAddTracks = checked))
                },
                enabled = editable,
            )
            CheckboxRow(
                label = "Guests can control playback",
                checked = settings.allowGuestsToControlPlayback,
                onCheckedChange = { checked ->
                    onSettingsChange?.invoke(settings.copy(allowGuestsToControlPlayback = checked))
                },
                enabled = editable,
            )
            CheckboxRow(
                label = "Require approval to join",
                checked = settings.requireHostApprovalToJoin,
                onCheckedChange = { checked ->
                    onSettingsChange?.invoke(settings.copy(requireHostApprovalToJoin = checked))
                },
                enabled = editable,
            )
        }
    }
}
