/*
 * YumaPlayer (2026) | Modified work by MuwMix
 * ArchiveTune (2026) | Original work by © Rukamori
 * GPL-3.0 License | Contributors: see git history
 */

package moe.rukamori.archivetune.together

/**
 * Platform-neutral categories for relay (online) failures.
 *
 * The Android app historically inlined this root-cause walk in
 * `MusicService.togetherOnlineErrorMessage`; extracting it lets both platforms map
 * one classifier to their own localized strings and stay behaviorally identical
 * (same order, same branches, same fallbacks).
 */
sealed interface TogetherOnlineErrorKind {
    /** HTTP 404 from create/resolve — the session code no longer exists. */
    data object SessionNotFound : TogetherOnlineErrorKind

    /** HTTP 5xx from the relay. */
    data object ServerError : TogetherOnlineErrorKind

    /** API failure carrying its own human-readable message (e.g. "Unauthorized"). */
    data class WithMessage(val message: String) : TogetherOnlineErrorKind

    /** DNS failure, refused connection, or TLS handshake failure. */
    data object ServerUnreachable : TogetherOnlineErrorKind

    /** Connect/read timeout. */
    data object TimedOut : TogetherOnlineErrorKind

    /** Anything else — callers fall back to a generic network message. */
    data object Unknown : TogetherOnlineErrorKind
}

/**
 * Classifies [t] into a [TogetherOnlineErrorKind].
 *
 * API failures ([TogetherOnlineApiException]) are classified by status code first and never
 * fall through to the cause chain (matching the Android behavior this replaces); everything
 * else is classified by the ROOT cause so wrapped transport failures map correctly.
 */
fun classifyOnlineError(t: Throwable): TogetherOnlineErrorKind {
    if (t is TogetherOnlineApiException) {
        val code = t.statusCode
        val message = t.message
        return when {
            code == 404 -> TogetherOnlineErrorKind.SessionNotFound
            code != null && code in 500..599 -> TogetherOnlineErrorKind.ServerError
            message != null -> TogetherOnlineErrorKind.WithMessage(message)
            else -> TogetherOnlineErrorKind.Unknown
        }
    }

    val root = generateSequence(t) { it.cause }.lastOrNull() ?: t
    return when (root) {
        is java.net.UnknownHostException -> TogetherOnlineErrorKind.ServerUnreachable
        is java.net.ConnectException -> TogetherOnlineErrorKind.ServerUnreachable
        is java.net.SocketTimeoutException -> TogetherOnlineErrorKind.TimedOut
        is javax.net.ssl.SSLHandshakeException -> TogetherOnlineErrorKind.ServerUnreachable
        else -> TogetherOnlineErrorKind.Unknown
    }
}
