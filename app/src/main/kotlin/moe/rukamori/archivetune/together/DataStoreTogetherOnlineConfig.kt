/*
 * YumaPlayer (2026) | Modified work by MuwMix
 * ArchiveTune (2026) | Original work by © Rukamori
 * GPL-3.0 License | Contributors: see git history
 */

package moe.rukamori.archivetune.together

import androidx.datastore.core.DataStore
import androidx.datastore.preferences.core.Preferences
import androidx.datastore.preferences.core.edit
import moe.rukamori.archivetune.constants.TogetherOnlineEndpointCacheKey
import moe.rukamori.archivetune.constants.TogetherOnlineEndpointLastCheckedAtKey
import moe.rukamori.archivetune.constants.TogetherOnlineServerUrlKey
import moe.rukamori.archivetune.constants.TogetherOnlineServersKey
import moe.rukamori.archivetune.constants.TogetherOnlineTokenKey
import moe.rukamori.archivetune.utils.getAsync

/** DataStore-backed [TogetherOnlineConfigStore] used by the Android app. */
class DataStoreTogetherOnlineConfig(
    private val dataStore: DataStore<Preferences>,
) : TogetherOnlineConfigStore {
    override suspend fun serversRaw(): String =
        dataStore.getAsync(TogetherOnlineServersKey).orEmpty()

    override suspend fun configuredServerUrlRaw(): String =
        dataStore.getAsync(TogetherOnlineServerUrlKey).orEmpty()

    override suspend fun bearerTokenRaw(): String =
        dataStore.getAsync(TogetherOnlineTokenKey).orEmpty()

    override suspend fun endpointCacheUrl(): String =
        dataStore.getAsync(TogetherOnlineEndpointCacheKey).orEmpty()

    override suspend fun endpointLastCheckedAtMs(): Long =
        dataStore.getAsync(TogetherOnlineEndpointLastCheckedAtKey, 0L)

    override suspend fun saveEndpointCache(url: String, lastCheckedAtMs: Long) {
        dataStore.edit { prefs ->
            prefs[TogetherOnlineEndpointCacheKey] = url
            prefs[TogetherOnlineEndpointLastCheckedAtKey] = lastCheckedAtMs
        }
    }

    override suspend fun saveEndpointLastCheckedAt(lastCheckedAtMs: Long) {
        dataStore.edit { prefs ->
            prefs[TogetherOnlineEndpointLastCheckedAtKey] = lastCheckedAtMs
        }
    }
}
