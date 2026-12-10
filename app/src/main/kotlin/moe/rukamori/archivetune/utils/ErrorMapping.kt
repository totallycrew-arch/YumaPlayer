/*
 * YumaPlayer (2026) | Original work by MuwMix / GPL-3.0 License
 */

package moe.rukamori.archivetune.utils

import io.ktor.client.plugins.ServerResponseException
import moe.rukamori.archivetune.R
import moe.rukamori.archivetune.spotify.Spotify

/**
 * Maps low-level network/API exceptions to a message the user can act on.
 * The last resort stays [R.string.error_unknown], but known failures no longer
 * all collapse into it.
 */
fun Throwable.userFacingErrorRes(): Int {
    var current: Throwable? = this
    while (current != null) {
        when (current) {
            is ServerResponseException -> {
                if (current.response.status.value in 500..599) return R.string.error_service_unavailable
            }
            is Spotify.SpotifyException -> {
                return when (current.statusCode) {
                    401, 403 -> R.string.spotify_not_connected
                    412 -> R.string.error_data_changed
                    429 -> R.string.error_rate_limited
                    else -> R.string.error_unknown
                }
            }
        }
        current = current.cause
    }
    return R.string.error_unknown
}
