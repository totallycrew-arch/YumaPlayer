/*
 * YumaPlayer (2026) | GPL-3.0 License | Contributors: see git history
 */

package moe.rukamori.archivetune.together

/**
 * The id forms that may travel on [TogetherTrack.id] (ADR-017 wire contract).
 *
 * Hosts put their own local media id on the wire: an Android host sends the
 * Spotify placeholder form (`spotify:<id>`) or a raw YouTube id, while the
 * Spicetify host slices `spotify:track:` off Spotify uris and sends the bare
 * 22-char id. A guest must accept every form, so this object is the single
 * mapping between wire ids and the local `spotify:<id>` placeholder that
 * Spotify-aware playback resolves to a YouTube stream (SpotifyPlaceholders).
 * YouTube ids and every other id pass through untouched.
 */
object TogetherTrackIds {
    private const val SPOTIFY_PREFIX = "spotify:"
    private const val SPOTIFY_TRACK_URI_PREFIX = "spotify:track:"
    private const val SPOTIFY_TRACK_ID_LENGTH = 22

    /** True for a clean Spotify track id: 22 ASCII base62 characters. */
    fun isSpotifyTrackId(value: String?): Boolean =
        value != null &&
            value.length == SPOTIFY_TRACK_ID_LENGTH &&
            value.all { it in 'A'..'Z' || it in 'a'..'z' || it in '0'..'9' }

    /**
     * The clean Spotify id when [id] denotes a Spotify track (bare,
     * `spotify:<id>` or `spotify:track:<id>`), null otherwise.
     */
    fun cleanSpotifyId(id: String?): String? {
        val trimmed = id?.trim().orEmpty()
        if (trimmed.isEmpty()) return null
        val candidate =
            when {
                trimmed.startsWith(SPOTIFY_TRACK_URI_PREFIX) -> trimmed.removePrefix(SPOTIFY_TRACK_URI_PREFIX)
                trimmed.startsWith(SPOTIFY_PREFIX) -> trimmed.removePrefix(SPOTIFY_PREFIX)
                else -> trimmed
            }
        return candidate.takeIf { isSpotifyTrackId(it) }
    }

    /**
     * The local media id for a wire id: `spotify:<id>` for Spotify tracks so
     * the app's Spotify placeholder resolver recognises them, the trimmed wire
     * id otherwise.
     */
    fun localMediaId(id: String): String =
        cleanSpotifyId(id)?.let { SPOTIFY_PREFIX + it } ?: id.trim()

    /**
     * Comparison key shared by every room-state id check: the clean Spotify id,
     * or the trimmed id for YouTube/other tracks. Blank ids produce a blank key.
     */
    fun canonical(id: String?): String = cleanSpotifyId(id) ?: id?.trim().orEmpty()

    /** True when both ids denote the same track regardless of their wire form. */
    fun matches(
        a: String?,
        b: String?,
    ): Boolean {
        val left = canonical(a)
        return left.isNotEmpty() && left == canonical(b)
    }
}
