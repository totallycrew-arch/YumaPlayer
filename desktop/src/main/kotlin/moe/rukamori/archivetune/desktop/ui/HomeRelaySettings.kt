/*
 * YumaPlayer (2026) | Modified work by MuwMix
 * ArchiveTune (2026) | Original work by © Rukamori
 * GPL-3.0 License | Contributors: see git history
 */

package moe.rukamori.archivetune.desktop.ui

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.material3.Button
import androidx.compose.material3.Card
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Modifier
import androidx.compose.ui.text.input.PasswordVisualTransformation
import androidx.compose.ui.unit.dp
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.launch
import moe.rukamori.archivetune.desktop.config.DesktopTogetherConfigStore

/** Relay endpoint override (server list + bearer token) shown on the home screen. */
@Composable
internal fun RelaySettingsCard(
    config: DesktopTogetherConfigStore,
    serversRaw: String,
    onServersChange: (String) -> Unit,
    tokenRaw: String,
    onTokenChange: (String) -> Unit,
    scope: CoroutineScope,
) {
    Card(modifier = Modifier.fillMaxWidth()) {
        Column(
            modifier = Modifier.padding(16.dp),
            verticalArrangement = Arrangement.spacedBy(12.dp),
        ) {
            Text(text = "Relay settings", style = MaterialTheme.typography.titleMedium)
            Text(
                text = "Server list — one URL per line. Blank uses the built-in discovery. " +
                    "The access token overrides the build-time default.",
                style = MaterialTheme.typography.bodySmall,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
            )
            OutlinedTextField(
                value = serversRaw,
                onValueChange = onServersChange,
                label = { Text("Servers") },
                modifier = Modifier.fillMaxWidth(),
                minLines = 3,
            )
            OutlinedTextField(
                value = tokenRaw,
                onValueChange = onTokenChange,
                label = { Text("Access token") },
                modifier = Modifier.fillMaxWidth(),
                singleLine = true,
                visualTransformation = PasswordVisualTransformation(),
            )
            Button(
                onClick = {
                    scope.launch {
                        config.setServersRaw(serversRaw)
                        config.setBearerTokenRaw(tokenRaw)
                    }
                },
                modifier = Modifier.fillMaxWidth(),
            ) {
                Text("Save relay settings")
            }
        }
    }
}
