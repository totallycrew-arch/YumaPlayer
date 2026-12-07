/*
 * YumaPlayer (2026) | Modified work by MuwMix
 * ArchiveTune (2026) | Original work by © Rukamori
 * GPL-3.0 License | Contributors: see git history
 */

package moe.rukamori.archivetune.desktop.config

import java.io.File
import java.nio.file.AtomicMoveNotSupportedException
import java.nio.file.Files
import java.nio.file.StandardCopyOption
import java.util.Properties
import java.util.UUID
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.withContext
import moe.rukamori.archivetune.together.TogetherOnlineConfigStore

/**
 * [TogetherOnlineConfigStore] plus desktop-only settings, persisted in one small
 * properties file (default `~/.yumaplayer/relay.properties`).
 *
 * Every access re-reads the file under a mutex: writes are rare (endpoint cache,
 * settings edits) and the file stays tiny, so correctness beats caching here.
 * Saves go through a temp file + move so a crash mid-write never truncates it.
 */
class DesktopTogetherConfigStore(
    private val file: File,
) : TogetherOnlineConfigStore {
    private val mutex = Mutex()

    // --- TogetherOnlineConfigStore (endpoint resolution) ---

    override suspend fun serversRaw(): String = readValue(KeyServers)

    override suspend fun configuredServerUrlRaw(): String = readValue(KeyServerUrl)

    override suspend fun bearerTokenRaw(): String = readValue(KeyBearerToken)

    override suspend fun endpointCacheUrl(): String = readValue(KeyEndpointCacheUrl)

    override suspend fun endpointLastCheckedAtMs(): Long =
        readValue(KeyEndpointLastCheckedAt).toLongOrNull() ?: 0L

    override suspend fun saveEndpointCache(
        url: String,
        lastCheckedAtMs: Long,
    ) {
        writeValues(
            KeyEndpointCacheUrl to url,
            KeyEndpointLastCheckedAt to lastCheckedAtMs.toString(),
        )
    }

    override suspend fun saveEndpointLastCheckedAt(lastCheckedAtMs: Long) {
        writeValues(KeyEndpointLastCheckedAt to lastCheckedAtMs.toString())
    }

    // --- Desktop-only settings (not part of the shared interface) ---

    /** Last display name entered in the UI, blank when never set. */
    suspend fun displayName(): String = readValue(KeyDisplayName)

    suspend fun setDisplayName(value: String) = writeValues(KeyDisplayName to value)

    /** Server list override (one URL per line) written by the settings UI. */
    suspend fun setServersRaw(value: String) = writeValues(KeyServers to value)

    /** User-configured relay token; blank falls back to the build-time default (§6). */
    suspend fun setBearerTokenRaw(value: String) = writeValues(KeyBearerToken to value)

    /** Stable protocol identity for this install, created on first use (mirrors Android). */
    suspend fun getOrCreateClientId(): String {
        val existing = readValue(KeyClientId)
        if (existing.isNotBlank()) return existing
        val generated = UUID.randomUUID().toString()
        writeValues(KeyClientId to generated)
        return generated
    }

    private suspend fun readValue(key: String): String =
        mutex.withLock {
            withContext(Dispatchers.IO) { loadProperties().getProperty(key).orEmpty() }
        }

    private suspend fun writeValues(vararg entries: Pair<String, String>) {
        mutex.withLock {
            withContext(Dispatchers.IO) {
                val props = loadProperties()
                entries.forEach { (key, value) -> props.setProperty(key, value) }
                saveProperties(props)
            }
        }
    }

    private fun loadProperties(): Properties {
        val props = Properties()
        if (file.exists()) file.inputStream().use { props.load(it) }
        return props
    }

    private fun saveProperties(props: Properties) {
        file.parentFile?.mkdirs()
        val tmp = File(file.parentFile, "${file.name}.tmp")
        tmp.outputStream().use { props.store(it, "YumaPlayer desktop relay settings") }
        try {
            Files.move(
                tmp.toPath(),
                file.toPath(),
                StandardCopyOption.REPLACE_EXISTING,
                StandardCopyOption.ATOMIC_MOVE,
            )
        } catch (_: AtomicMoveNotSupportedException) {
            Files.move(tmp.toPath(), file.toPath(), StandardCopyOption.REPLACE_EXISTING)
        }
    }

    companion object {
        private const val KeyServers = "servers"
        private const val KeyServerUrl = "serverUrl"
        private const val KeyBearerToken = "bearerToken"
        private const val KeyEndpointCacheUrl = "endpointCacheUrl"
        private const val KeyEndpointLastCheckedAt = "endpointLastCheckedAtMs"
        private const val KeyDisplayName = "displayName"
        private const val KeyClientId = "clientId"

        /** Default location: `~/.yumaplayer/relay.properties`. */
        fun defaultFile(): File =
            File(System.getProperty("user.home"), ".yumaplayer${File.separator}relay.properties")
    }
}
