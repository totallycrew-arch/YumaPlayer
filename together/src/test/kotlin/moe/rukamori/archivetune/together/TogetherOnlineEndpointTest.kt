package moe.rukamori.archivetune.together

import kotlinx.coroutines.runBlocking
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class TogetherOnlineEndpointTest {

    private class FakeConfigStore : TogetherOnlineConfigStore {
        var servers = ""
        var configuredUrl = ""
        var token = ""
        var cacheUrl = ""
        var lastCheckedAtMs = 0L
        var savedCacheUrl: String? = null
        var savedLastCheckedAtMs: Long? = null

        override suspend fun serversRaw(): String = servers

        override suspend fun configuredServerUrlRaw(): String = configuredUrl

        override suspend fun bearerTokenRaw(): String = token

        override suspend fun endpointCacheUrl(): String = cacheUrl

        override suspend fun endpointLastCheckedAtMs(): Long = lastCheckedAtMs

        override suspend fun saveEndpointCache(url: String, lastCheckedAtMs: Long) {
            cacheUrl = url
            this.lastCheckedAtMs = lastCheckedAtMs
            savedCacheUrl = url
            savedLastCheckedAtMs = lastCheckedAtMs
        }

        override suspend fun saveEndpointLastCheckedAt(lastCheckedAtMs: Long) {
            this.lastCheckedAtMs = lastCheckedAtMs
            savedLastCheckedAtMs = lastCheckedAtMs
        }
    }

    @Test
    fun normalizeBaseUrl_acceptsHttpAndStripsTrailingSlash() {
        assertEquals(
            "https://together.example.com",
            TogetherOnlineEndpoint.normalizeBaseUrlOrNull("  https://together.example.com/  "),
        )
        assertEquals(
            "https://together.example.com:8443/v1",
            TogetherOnlineEndpoint.normalizeBaseUrlOrNull("https://together.example.com:8443/v1"),
        )
        assertEquals(
            "http://192.168.1.10:42117",
            TogetherOnlineEndpoint.normalizeBaseUrlOrNull("http://192.168.1.10:42117"),
        )
    }

    @Test
    fun normalizeBaseUrl_convertsWebSocketSchemes() {
        assertEquals(
            "https://together.example.com",
            TogetherOnlineEndpoint.normalizeBaseUrlOrNull("wss://together.example.com"),
        )
        assertEquals(
            "http://10.0.0.2:8080",
            TogetherOnlineEndpoint.normalizeBaseUrlOrNull("ws://10.0.0.2:8080"),
        )
    }

    @Test
    fun normalizeBaseUrl_rejectsMalformedInput() {
        assertNull(TogetherOnlineEndpoint.normalizeBaseUrlOrNull(""))
        assertNull(TogetherOnlineEndpoint.normalizeBaseUrlOrNull("   "))
        assertNull(TogetherOnlineEndpoint.normalizeBaseUrlOrNull("together.example.com"))
        assertNull(TogetherOnlineEndpoint.normalizeBaseUrlOrNull("ftp://together.example.com"))
        assertNull(TogetherOnlineEndpoint.normalizeBaseUrlOrNull("https://"))
        assertNull(TogetherOnlineEndpoint.normalizeBaseUrlOrNull("not a url"))
        assertFalse(TogetherOnlineEndpoint.isValidServerUrl("example"))
        assertTrue(TogetherOnlineEndpoint.isValidServerUrl("https://example.com"))
    }

    @Test
    fun configuredBaseUrl_returnsStoredValueOrNullWhenUnset() =
        runBlocking {
            val store = FakeConfigStore()
            assertNull(TogetherOnlineEndpoint.configuredBaseUrlOrNull(store))

            store.configuredUrl = "https://relay.example.com/"

            assertEquals(
                "https://relay.example.com",
                TogetherOnlineEndpoint.configuredBaseUrlOrNull(store),
            )
        }

    @Test
    fun configuredBaseUrl_ignoresStoredInvalidValue() =
        runBlocking {
            val store = FakeConfigStore()
            store.configuredUrl = "not-a-url"

            assertNull(TogetherOnlineEndpoint.configuredBaseUrlOrNull(store))
        }

    @Test
    fun bearerToken_prefersConfiguredTokenOverBuildDefault() =
        runBlocking {
            val store = FakeConfigStore()
            store.token = "  configured-secret  "

            assertEquals(
                "configured-secret",
                TogetherOnlineEndpoint.bearerTokenOrNull(store, "build-default-secret"),
            )
        }

    @Test
    fun bearerToken_fallsBackToBuildDefaultOnlyWhenConfiguredBlank() =
        runBlocking {
            val store = FakeConfigStore()

            assertEquals(
                "build-default-secret",
                TogetherOnlineEndpoint.bearerTokenOrNull(store, " build-default-secret "),
            )
            assertNull(TogetherOnlineEndpoint.bearerTokenOrNull(store, "   "))
        }

    @Test
    fun baseUrlOrNull_prefersServerListOverConfiguredUrl() =
        runBlocking {
            val store = FakeConfigStore()
            store.servers = "https://first.example.com\nhttps://second.example.com"
            store.configuredUrl = "https://configured.example.com"

            assertEquals(
                "https://first.example.com",
                TogetherOnlineEndpoint.baseUrlOrNull(store),
            )
        }

    @Test
    fun baseUrlOrNull_usesCachedDiscoveryWithinTtlWithoutRefetch() =
        runBlocking {
            val store = FakeConfigStore()
            store.cacheUrl = "https://cached.example.com"
            store.lastCheckedAtMs = System.currentTimeMillis() - 60_000L

            assertEquals(
                "https://cached.example.com",
                TogetherOnlineEndpoint.baseUrlOrNull(store),
            )
            assertNull(store.savedCacheUrl)
        }
}
