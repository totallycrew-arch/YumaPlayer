/*
 * YumaPlayer (2026) | Modified work by MuwMix
 * ArchiveTune (2026) | Original work by © Rukamori
 * GPL-3.0 License | Contributors: see git history
 */

package moe.rukamori.archivetune.desktop

import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.runtime.Composable
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.ui.Modifier
import moe.rukamori.archivetune.desktop.session.RelaySessionController
import moe.rukamori.archivetune.desktop.ui.HomeScreen
import moe.rukamori.archivetune.desktop.ui.NoticeBanner
import moe.rukamori.archivetune.desktop.ui.SessionScreen
import moe.rukamori.archivetune.together.TogetherSessionState
import org.koin.compose.koinInject

/** Root: routes between home (Idle/Error) and the live session view. */
@Composable
fun App() {
    val controller: RelaySessionController = koinInject()
    val sessionState by controller.sessionState.collectAsState()
    val notice by controller.notice.collectAsState()

    MaterialTheme {
        Surface(modifier = Modifier.fillMaxSize()) {
            Column(modifier = Modifier.fillMaxSize()) {
                notice?.let { message ->
                    NoticeBanner(
                        message = message,
                        onDismiss = controller::clearNotice,
                    )
                }
                when (val state = sessionState) {
                    TogetherSessionState.Idle -> HomeScreen(controller, errorMessage = null)

                    is TogetherSessionState.Error ->
                        HomeScreen(
                            controller = controller,
                            errorMessage = state.message,
                        )

                    else -> SessionScreen(controller = controller, state = state)
                }
            }
        }
    }
}
