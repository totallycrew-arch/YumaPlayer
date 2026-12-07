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
import androidx.compose.material3.Button
import androidx.compose.material3.Card
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.unit.dp
import kotlinx.coroutines.launch
import moe.rukamori.archivetune.desktop.config.DesktopTogetherConfigStore
import moe.rukamori.archivetune.desktop.session.RelayConnection
import moe.rukamori.archivetune.desktop.session.RelaySessionController
import moe.rukamori.archivetune.together.TogetherRoomSettings
import org.koin.compose.koinInject

/**
 * Landing screen: display name, host card, join card, and the relay settings
 * (server list + token override) behind a toggle.
 */
@Composable
fun HomeScreen(
    controller: RelaySessionController,
    errorMessage: String?,
) {
    val config = koinInject<DesktopTogetherConfigStore>()
    val connection by controller.connection.collectAsState()
    val scope = rememberCoroutineScope()
    val busy = connection != RelayConnection.None

    var displayName by remember { mutableStateOf("") }
    var code by remember { mutableStateOf("") }
    var settings by remember { mutableStateOf(TogetherRoomSettings()) }
    var showRelaySettings by remember { mutableStateOf(false) }
    var serversRaw by remember { mutableStateOf("") }
    var tokenRaw by remember { mutableStateOf("") }

    LaunchedEffect(Unit) {
        displayName = config.displayName()
        serversRaw = config.serversRaw()
        tokenRaw = config.bearerTokenRaw()
    }

    Column(
        modifier = Modifier.fillMaxSize().padding(24.dp).verticalScroll(rememberScrollState()),
        verticalArrangement = Arrangement.spacedBy(16.dp),
    ) {
        Text(text = "YumaPlayer — Music Together", style = MaterialTheme.typography.headlineSmall)
        Text(
            text = "Listen along with friends over the online relay.",
            style = MaterialTheme.typography.bodyMedium,
            color = MaterialTheme.colorScheme.onSurfaceVariant,
        )

        errorMessage?.let { ErrorBanner(message = it, onDismiss = controller::dismissError) }

        OutlinedTextField(
            value = displayName,
            onValueChange = { displayName = it },
            label = { Text("Display name") },
            modifier = Modifier.fillMaxWidth(),
            singleLine = true,
        )

        Row(
            modifier = Modifier.fillMaxWidth(),
            horizontalArrangement = Arrangement.spacedBy(16.dp),
        ) {
            HostCard(
                controller = controller,
                config = config,
                displayName = displayName,
                settings = settings,
                onSettingsChange = { settings = it },
                busy = busy,
                scope = scope,
                modifier = Modifier.weight(1f),
            )
            JoinCard(
                controller = controller,
                config = config,
                displayName = displayName,
                code = code,
                onCodeChange = { code = it },
                busy = busy,
                scope = scope,
                modifier = Modifier.weight(1f),
            )
        }

        OutlinedButton(onClick = { showRelaySettings = !showRelaySettings }) {
            Text(if (showRelaySettings) "Hide relay settings" else "Relay settings")
        }

        if (showRelaySettings) {
            RelaySettingsCard(
                config = config,
                serversRaw = serversRaw,
                onServersChange = { serversRaw = it },
                tokenRaw = tokenRaw,
                onTokenChange = { tokenRaw = it },
                scope = scope,
            )
        }
    }
}

@Composable
private fun HostCard(
    controller: RelaySessionController,
    config: DesktopTogetherConfigStore,
    displayName: String,
    settings: TogetherRoomSettings,
    onSettingsChange: (TogetherRoomSettings) -> Unit,
    busy: Boolean,
    scope: kotlinx.coroutines.CoroutineScope,
    modifier: Modifier = Modifier,
) {
    Card(modifier = modifier) {
        Column(
            modifier = Modifier.padding(16.dp),
            verticalArrangement = Arrangement.spacedBy(12.dp),
        ) {
            Text(text = "Host a session", style = MaterialTheme.typography.titleMedium)
            Text(
                text = "Create a room and share the code with friends.",
                style = MaterialTheme.typography.bodySmall,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
            )
            CheckboxRow(
                label = "Guests can add tracks",
                checked = settings.allowGuestsToAddTracks,
                onCheckedChange = { onSettingsChange(settings.copy(allowGuestsToAddTracks = it)) },
            )
            CheckboxRow(
                label = "Guests can control playback",
                checked = settings.allowGuestsToControlPlayback,
                onCheckedChange = { onSettingsChange(settings.copy(allowGuestsToControlPlayback = it)) },
            )
            CheckboxRow(
                label = "Require approval to join",
                checked = settings.requireHostApprovalToJoin,
                onCheckedChange = { onSettingsChange(settings.copy(requireHostApprovalToJoin = it)) },
            )
            Button(
                onClick = {
                    scope.launch { config.setDisplayName(displayName) }
                    controller.hostSession(displayName, settings)
                },
                enabled = !busy,
                modifier = Modifier.fillMaxWidth(),
            ) {
                Text(if (busy) "Working…" else "Create session")
            }
        }
    }
}

@Composable
private fun JoinCard(
    controller: RelaySessionController,
    config: DesktopTogetherConfigStore,
    displayName: String,
    code: String,
    onCodeChange: (String) -> Unit,
    busy: Boolean,
    scope: kotlinx.coroutines.CoroutineScope,
    modifier: Modifier = Modifier,
) {
    Card(modifier = modifier) {
        Column(
            modifier = Modifier.padding(16.dp),
            verticalArrangement = Arrangement.spacedBy(12.dp),
        ) {
            Text(text = "Join a session", style = MaterialTheme.typography.titleMedium)
            Text(
                text = "Enter the code a friend shared with you.",
                style = MaterialTheme.typography.bodySmall,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
            )
            OutlinedTextField(
                value = code,
                onValueChange = onCodeChange,
                label = { Text("Session code") },
                modifier = Modifier.fillMaxWidth(),
                singleLine = true,
            )
            Button(
                onClick = {
                    scope.launch { config.setDisplayName(displayName) }
                    controller.joinSession(code, displayName)
                },
                enabled = !busy && code.isNotBlank(),
                modifier = Modifier.fillMaxWidth(),
            ) {
                Text(if (busy) "Working…" else "Join")
            }
        }
    }
}
