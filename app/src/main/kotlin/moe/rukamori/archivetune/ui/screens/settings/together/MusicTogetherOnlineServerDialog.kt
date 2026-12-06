/*
 * YumaPlayer (2026) | Modified work by MuwMix
 * ArchiveTune (2026) | Original work by © Rukamori
 * GPL-3.0 License | Contributors: see git history
 */

@file:OptIn(ExperimentalMaterial3ExpressiveApi::class)

package moe.rukamori.archivetune.ui.screens.settings.together

import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.ExperimentalMaterial3ExpressiveApi
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.input.KeyboardType
import kotlinx.coroutines.delay
import moe.rukamori.archivetune.R
import moe.rukamori.archivetune.together.TogetherOnlineEndpoint
import moe.rukamori.archivetune.ui.component.DefaultDialog

/**
 * Two-field editor for the online relay used by Music Together sessions:
 * the server base URL and its bearer token. Both values are optional —
 * blank input falls back to the built-in defaults.
 */
@Composable
internal fun OnlineServerDialog(
    initialServerUrl: String,
    initialToken: String,
    onDone: (serverUrl: String, token: String) -> Unit,
    onDismiss: () -> Unit,
) {
    var serverUrl by rememberSaveable { mutableStateOf(initialServerUrl) }
    var token by rememberSaveable { mutableStateOf(initialToken) }
    val focusRequester = remember { FocusRequester() }

    LaunchedEffect(Unit) {
        delay(300)
        focusRequester.requestFocus()
    }

    val serverUrlValid = serverUrl.isBlank() || TogetherOnlineEndpoint.isValidServerUrl(serverUrl)

    DefaultDialog(
        onDismiss = onDismiss,
        title = { Text(text = stringResource(R.string.together_online_server)) },
        buttons = {
            TextButton(
                onClick = onDismiss,
                shapes = ButtonDefaults.shapes(),
            ) {
                Text(text = stringResource(android.R.string.cancel))
            }
            TextButton(
                enabled = serverUrlValid,
                onClick = {
                    onDone(serverUrl.trim(), token.trim())
                    onDismiss()
                },
                shapes = ButtonDefaults.shapes(),
            ) {
                Text(text = stringResource(android.R.string.ok))
            }
        },
    ) {
        OutlinedTextField(
            value = serverUrl,
            onValueChange = { serverUrl = it },
            label = { Text(text = stringResource(R.string.together_online_server_url)) },
            placeholder = { Text(text = stringResource(R.string.together_online_server_url_hint)) },
            isError = !serverUrlValid,
            supportingText = {
                Text(
                    text =
                        if (serverUrlValid) {
                            stringResource(R.string.together_online_server_url_help)
                        } else {
                            stringResource(R.string.together_invalid_server_address)
                        },
                )
            },
            singleLine = true,
            keyboardOptions =
                KeyboardOptions(
                    keyboardType = KeyboardType.Uri,
                    imeAction = ImeAction.Next,
                ),
            modifier =
                Modifier
                    .fillMaxWidth()
                    .focusRequester(focusRequester),
        )
        OutlinedTextField(
            value = token,
            onValueChange = { token = it },
            label = { Text(text = stringResource(R.string.together_online_token)) },
            placeholder = { Text(text = stringResource(R.string.together_online_token_hint)) },
            supportingText = { Text(text = stringResource(R.string.together_online_token_help)) },
            singleLine = true,
            keyboardOptions =
                KeyboardOptions(
                    keyboardType = KeyboardType.Password,
                    imeAction = ImeAction.Done,
                ),
            keyboardActions =
                KeyboardActions(
                    onDone = {
                        if (serverUrlValid) {
                            onDone(serverUrl.trim(), token.trim())
                            onDismiss()
                        }
                    },
                ),
            modifier = Modifier.fillMaxWidth(),
        )
    }
}
