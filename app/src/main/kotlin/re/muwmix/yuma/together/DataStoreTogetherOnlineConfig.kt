/*
 * YumaPlayer (2026) | Modified work by MuwMix
 * ArchiveTune (2026) | Original work by © Rukamori
 * GPL-3.0 License | Contributors: see git history
 */

package re.muwmix.yuma.together

import androidx.datastore.core.DataStore
import androidx.datastore.preferences.core.Preferences
import androidx.datastore.preferences.core.edit
import re.muwmix.yuma.constants.TogetherOnlineEndpointCacheKey
import re.muwmix.yuma.constants.TogetherOnlineEndpointLastCheckedAtKey
import re.muwmix.yuma.constants.TogetherOnlineServerUrlKey
import re.muwmix.yuma.constants.TogetherOnlineServersKey
import re.muwmix.yuma.constants.TogetherOnlineTokenKey
import re.muwmix.yuma.utils.getAsync
import moe.rukamori.archivetune.together.TogetherOnlineConfigStore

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
