/*
 * YumaPlayer (2026) | Modified work by MuwMix
 * ArchiveTune (2026) | Original work by © Rukamori
 * GPL-3.0 License | Contributors: see git history
 */

package moe.rukamori.archivetune.desktop.log

import moe.rukamori.archivetune.together.TogetherLog

/**
 * Stdout logger for the shared protocol code. The `D/Tag: message` layout mirrors
 * logcat so existing greps for `TogetherDebug` keep working when debugging on desktop.
 */
class DesktopTogetherLog : TogetherLog {
    override fun d(
        tag: String,
        message: String,
    ) {
        println("D/$tag: $message")
    }

    override fun w(
        tag: String,
        message: String,
        throwable: Throwable?,
    ) {
        println("W/$tag: $message")
        throwable?.printStackTrace()
    }
}
