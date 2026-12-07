/*
 * YumaPlayer (2026) | Modified work by MuwMix
 * ArchiveTune (2026) | Original work by © Rukamori
 * GPL-3.0 License | Contributors: see git history
 */

package moe.rukamori.archivetune.desktop.di

import moe.rukamori.archivetune.desktop.config.DesktopTogetherConfigStore
import moe.rukamori.archivetune.desktop.log.DesktopTogetherLog
import moe.rukamori.archivetune.desktop.session.RelaySessionController
import moe.rukamori.archivetune.together.TogetherLog
import moe.rukamori.archivetune.together.TogetherOnlineConfigStore
import org.koin.dsl.module

/** Desktop-only wiring (ADR-015): properties-file config, stdout logger, relay controller. */
val desktopModule =
    module {
        single { DesktopTogetherConfigStore(DesktopTogetherConfigStore.defaultFile()) }
        single<TogetherOnlineConfigStore> { get<DesktopTogetherConfigStore>() }
        single<TogetherLog> { DesktopTogetherLog() }
        single { RelaySessionController(config = get(), log = get()) }
    }
