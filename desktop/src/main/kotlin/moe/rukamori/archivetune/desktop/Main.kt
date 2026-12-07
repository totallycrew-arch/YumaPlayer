/*
 * YumaPlayer (2026) | Modified work by MuwMix
 * ArchiveTune (2026) | Original work by © Rukamori
 * GPL-3.0 License | Contributors: see git history
 */

package moe.rukamori.archivetune.desktop

import androidx.compose.ui.unit.dp
import androidx.compose.ui.window.Window
import androidx.compose.ui.window.application
import androidx.compose.ui.window.rememberWindowState
import moe.rukamori.archivetune.desktop.di.desktopModule
import org.koin.core.context.startKoin

fun main() {
    startKoin { modules(desktopModule) }
    application {
        Window(
            onCloseRequest = ::exitApplication,
            title = "YumaPlayer — Music Together",
            state = rememberWindowState(width = 1080.dp, height = 760.dp),
        ) {
            App()
        }
    }
}
