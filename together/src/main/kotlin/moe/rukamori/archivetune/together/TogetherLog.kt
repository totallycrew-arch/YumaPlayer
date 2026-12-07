/*
 * YumaPlayer (2026) | Modified work by MuwMix
 * ArchiveTune (2026) | Original work by © Rukamori
 * GPL-3.0 License | Contributors: see git history
 */

package moe.rukamori.archivetune.together

/**
 * Logging seam for the shared protocol code, which must not depend on an Android
 * logging framework. The Android app routes this into Timber; the desktop app into
 * its own logger; tests and callers that do not need diagnostics use [NoOp].
 */
interface TogetherLog {
    fun d(tag: String, message: String)

    fun w(tag: String, message: String, throwable: Throwable? = null)

    companion object {
        /** Discards everything; the default for callers without a wired logger. */
        val NoOp: TogetherLog =
            object : TogetherLog {
                override fun d(tag: String, message: String) = Unit

                override fun w(tag: String, message: String, throwable: Throwable?) = Unit
            }
    }
}
