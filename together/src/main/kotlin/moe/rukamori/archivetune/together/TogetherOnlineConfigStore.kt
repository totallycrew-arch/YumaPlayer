/*
 * YumaPlayer (2026) | Modified work by MuwMix
 * ArchiveTune (2026) | Original work by © Rukamori
 * GPL-3.0 License | Contributors: see git history
 */

package moe.rukamori.archivetune.together

/**
 * Platform storage behind [TogetherOnlineEndpoint] resolution.
 *
 * The Android app implements this over its DataStore preferences; the desktop app
 * over a properties file. All relay precedence rules stay in [TogetherOnlineEndpoint]
 * so both platforms resolve the endpoint identically.
 */
interface TogetherOnlineConfigStore {
    /** Raw server list from Settings (one URL per line), blank when unset. */
    suspend fun serversRaw(): String

    /** Raw single-server URL written by earlier builds, blank when unset. */
    suspend fun configuredServerUrlRaw(): String

    /** Raw user-configured relay access token, blank when unset. */
    suspend fun bearerTokenRaw(): String

    /** Cached discovery endpoint, blank when never resolved. */
    suspend fun endpointCacheUrl(): String

    /** Epoch millis of the last discovery attempt, 0 when never attempted. */
    suspend fun endpointLastCheckedAtMs(): Long

    /** Persist a freshly discovered endpoint together with its check time. */
    suspend fun saveEndpointCache(url: String, lastCheckedAtMs: Long)

    /** Refresh only the discovery attempt time (failed fetch or stale-cache reuse). */
    suspend fun saveEndpointLastCheckedAt(lastCheckedAtMs: Long)
}
