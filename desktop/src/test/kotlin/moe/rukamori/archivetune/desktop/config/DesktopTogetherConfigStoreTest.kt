package moe.rukamori.archivetune.desktop.config

import java.io.File
import kotlinx.coroutines.runBlocking
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder

class DesktopTogetherConfigStoreTest {
    @get:Rule
    val temporaryFolder = TemporaryFolder()

    private fun newStore(): DesktopTogetherConfigStore =
        DesktopTogetherConfigStore(File(temporaryFolder.root, "relay.properties"))

    @Test
    fun read_missingFile_returnsBlanksAndZero() =
        runBlocking {
            val store = newStore()
            assertEquals("", store.serversRaw())
            assertEquals("", store.configuredServerUrlRaw())
            assertEquals("", store.bearerTokenRaw())
            assertEquals("", store.endpointCacheUrl())
            assertEquals(0L, store.endpointLastCheckedAtMs())
            assertEquals("", store.displayName())
        }

    @Test
    fun displayName_roundTripsAcrossInstances() =
        runBlocking {
            val file = File(temporaryFolder.root, "relay.properties")
            DesktopTogetherConfigStore(file).setDisplayName("Alice")
            assertEquals("Alice", DesktopTogetherConfigStore(file).displayName())
        }

    @Test
    fun endpointCache_persistsUrlAndTimestamp() =
        runBlocking {
            val store = newStore()
            store.saveEndpointCache("https://relay.example.com", 123456789L)
            assertEquals("https://relay.example.com", store.endpointCacheUrl())
            assertEquals(123456789L, store.endpointLastCheckedAtMs())

            store.saveEndpointLastCheckedAt(987654321L)
            assertEquals(987654321L, store.endpointLastCheckedAtMs())
            assertEquals("https://relay.example.com", store.endpointCacheUrl())
        }

    @Test
    fun clientId_createdOnceAndStableAcrossInstances() =
        runBlocking {
            val file = File(temporaryFolder.root, "relay.properties")
            val first = DesktopTogetherConfigStore(file).getOrCreateClientId()
            val second = DesktopTogetherConfigStore(file).getOrCreateClientId()
            assertTrue(first.isNotBlank())
            assertEquals(first, second)
        }

    @Test
    fun serverList_writtenBySetter_readableThroughInterface() =
        runBlocking {
            val store = newStore()
            store.setServersRaw("https://a.example.com\nhttps://b.example.com")
            assertEquals("https://a.example.com\nhttps://b.example.com", store.serversRaw())
        }

    @Test
    fun save_createsMissingParentDirectories() =
        runBlocking {
            val nested = File(temporaryFolder.root, "nested/dir/relay.properties")
            DesktopTogetherConfigStore(nested).setDisplayName("Bob")
            assertTrue(nested.exists())
            assertEquals("Bob", DesktopTogetherConfigStore(nested).displayName())
        }
}
