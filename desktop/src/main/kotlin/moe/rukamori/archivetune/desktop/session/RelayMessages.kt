/*
 * YumaPlayer (2026) | Modified work by MuwMix
 * ArchiveTune (2026) | Original work by © Rukamori
 * GPL-3.0 License | Contributors: see git history
 */

package moe.rukamori.archivetune.desktop.session

import moe.rukamori.archivetune.together.TogetherOnlineErrorKind

/**
 * English desktop strings for relay failures. The Android app maps the very same
 * [TogetherOnlineErrorKind] values to localized strings, so both platforms stay
 * behaviorally aligned while each owns its wording.
 */
internal object RelayMessages {
    const val NotConfigured = "No relay server configured."
    const val TokenMissing = "Relay access token missing."
    const val InvalidServerUrl = "The relay returned an invalid server URL."
    const val NotAllowed = "Not allowed to join this session."
    const val HostLeft = "The host left the session."
    const val NetworkUnavailable = "Network unavailable."
    const val EnterCode = "Enter a session code."

    fun errorKind(kind: TogetherOnlineErrorKind): String =
        when (kind) {
            TogetherOnlineErrorKind.SessionNotFound -> "Session not found — check the code."
            TogetherOnlineErrorKind.ServerError -> "The relay server had an error."
            is TogetherOnlineErrorKind.WithMessage -> kind.message
            TogetherOnlineErrorKind.ServerUnreachable -> "Relay server unreachable."
            TogetherOnlineErrorKind.TimedOut -> "Connection to the relay timed out."
            TogetherOnlineErrorKind.Unknown -> NetworkUnavailable
        }
}
