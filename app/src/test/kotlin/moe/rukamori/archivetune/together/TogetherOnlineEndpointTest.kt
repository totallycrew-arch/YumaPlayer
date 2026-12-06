package moe.rukamori.archivetune.together

import androidx.datastore.core.DataStore
import androidx.datastore.preferences.core.PreferenceDataStoreFactory
import androidx.datastore.preferences.core.Preferences
import androidx.datastore.preferences.core.edit
import kotlinx.coroutines.runBlocking
import moe.rukamori.archivetune.constants.TogetherOnlineServerUrlKey
import moe.rukamori.archivetune.constants.TogetherOnlineTokenKey
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import java.io.File

class TogetherOnlineEndpointTest {

    private lateinit var dataStore: DataStore<Preferences>
    private lateinit var testFile: File

    @Before
    fun setup() {
        // DataStore creates the file itself; an existing one cannot be replaced on Windows.
        testFile = File.createTempFile("together_endpoint", ".preferences_pb").also { it.delete() }
        dataStore = PreferenceDataStoreFactory.create(
            produceFile = { testFile }
        )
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
            assertNull(TogetherOnlineEndpoint.configuredBaseUrlOrNull(dataStore))

            dataStore.edit { prefs ->
                prefs[TogetherOnlineServerUrlKey] = "https://relay.example.com/"
            }

            assertEquals(
                "https://relay.example.com",
                TogetherOnlineEndpoint.configuredBaseUrlOrNull(dataStore),
            )
        }

    @Test
    fun configuredBaseUrl_ignoresStoredInvalidValue() =
        runBlocking {
            dataStore.edit { prefs ->
                prefs[TogetherOnlineServerUrlKey] = "not-a-url"
            }

            assertNull(TogetherOnlineEndpoint.configuredBaseUrlOrNull(dataStore))
        }

    @Test
    fun bearerToken_prefersConfiguredTokenOverBuildDefault() =
        runBlocking {
            dataStore.edit { prefs ->
                prefs[TogetherOnlineTokenKey] = "  configured-secret  "
            }

            assertEquals("configured-secret", TogetherOnlineEndpoint.bearerTokenOrNull(dataStore))
        }
}
