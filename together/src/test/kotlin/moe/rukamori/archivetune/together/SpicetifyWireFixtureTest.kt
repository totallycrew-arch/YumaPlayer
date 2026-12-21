/*
 * YumaPlayer (2026) | GPL-3.0 License | Contributors: see git history
 */
package moe.rukamori.archivetune.together

import kotlinx.serialization.json.Json
import kotlinx.serialization.json.jsonObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Assert.fail
import org.junit.Test
import java.io.File

/**
 * ADR-017 wire conformance: the Spicetify extension re-implements the relay
 * protocol in JS, so both directions are pinned to the same fixtures:
 *  - this suite proves the Kotlin models decode everything the extension
 *    sends/receives and round-trips it without losing a single field
 *    (structural equality over the whole document catches renames and drops
 *    despite ignoreUnknownKeys);
 *  - spicetify/test/protocol.test.js proves the JS builders emit exactly the
 *    fixture field sets and can decode every fixture.
 *
 * Fixtures: the spicetify/test/fixtures directory (JSON files, kept next to
 * the extension).
 */
class SpicetifyWireFixtureTest {

    private fun fixturesDir(): File {
        var dir: File? = File(System.getProperty("user.dir")).absoluteFile
        while (dir != null) {
            val candidate = File(dir, "spicetify/test/fixtures")
            if (candidate.isDirectory) return candidate
            dir = dir.parentFile
        }
        fail("spicetify/test/fixtures not found from ${System.getProperty("user.dir")}")
        throw IllegalStateException("unreachable")
    }

    private fun fixtureFiles(): List<File> =
        fixturesDir()
            .listFiles { file -> file.isFile && file.extension == "json" }
            ?.sortedBy { it.name }
            ?: emptyList()

    @Test
    fun everyFixtureDecodesAndRoundTripsLosslessly() {
        val files = fixtureFiles()
        assertTrue("expected fixtures in ${fixturesDir()}", files.isNotEmpty())
        for (file in files) {
            val text = file.readText()
            val message = TogetherJson.json.decodeFromString(TogetherMessage.serializer(), text)
            val encoded = TogetherJson.json.encodeToString(TogetherMessage.serializer(), message)
            assertEquals(
                "fixture ${file.name} must round-trip byte-structurally",
                Json.parseToJsonElement(text),
                Json.parseToJsonElement(encoded),
            )
        }
    }

    @Test
    fun clientMessagesCarryEveryHelloField() {
        val text = File(fixturesDir(), "client_hello.json").readText()
        val message = TogetherJson.json.decodeFromString(TogetherMessage.serializer(), text) as ClientHello
        assertEquals(TogetherProtocolVersion, message.protocolVersion)
        assertEquals("sess-01HXYZ", message.sessionId)
        assertEquals("guest-key-abc", message.sessionKey)
        assertEquals("spicetify-abc12345", message.clientId)
        assertEquals("Guest", message.displayName)
    }

    @Test
    fun roomStateFixtureCarriesFullState() {
        val text = File(fixturesDir(), "room_state.json").readText()
        val message = TogetherJson.json.decodeFromString(TogetherMessage.serializer(), text) as RoomStateMessage
        val state = message.state
        assertEquals("sess-01HXYZ", state.sessionId)
        assertEquals("p-host", state.hostId)
        assertEquals(2, state.participants.size)
        assertEquals(2, state.queue.size)
        assertEquals(0, state.currentIndex)
        assertTrue(state.isPlaying)
        assertEquals(65432L, state.positionMs)
        assertEquals(123456789L, state.sentAtElapsedRealtimeMs)
        assertEquals("", state.lastActorId)
        assertEquals(7L, state.revision)
        assertEquals(1700000000123L, state.sentAtServerMs)
        assertEquals(12, state.windowStartIndex)
        assertEquals(listOf("uid-entry-1", "uid-entry-2"), state.queue.map { it.instanceId })
    }

    @Test
    fun v2ControlFixturesDecodeAsTypedMessages() {
        val offline = TogetherJson.json
            .decodeFromString(
                TogetherMessage.serializer(),
                File(fixturesDir(), "host_offline.json").readText(),
            ) as HostOffline
        assertEquals("sess-01HXYZ", offline.sessionId)
        assertEquals(150_000L, offline.graceMs)

        val online = TogetherJson.json
            .decodeFromString(
                TogetherMessage.serializer(),
                File(fixturesDir(), "host_online.json").readText(),
            ) as HostOnline
        assertEquals("sess-01HXYZ", online.sessionId)

        val leave = TogetherJson.json
            .decodeFromString(
                TogetherMessage.serializer(),
                File(fixturesDir(), "client_leave.json").readText(),
            ) as ClientLeave
        assertEquals("p-guest", leave.participantId)
    }

    @Test
    fun controlRequestFixtureKeepsTypedAction() {
        val text = File(fixturesDir(), "control_request.json").readText()
        val message = TogetherJson.json.decodeFromString(TogetherMessage.serializer(), text) as ControlRequest
        assertEquals(ControlAction.SeekTo(65000L), message.action)
        assertEquals("p-host", message.participantId)
    }

    @Test
    fun welcomeAndDecisionFixturesDecodeAsTypedMessages() {
        val welcome = TogetherJson.json
            .decodeFromString(
                TogetherMessage.serializer(),
                File(fixturesDir(), "server_welcome.json").readText(),
            ) as ServerWelcome
        assertEquals(ServerRole.GUEST, welcome.role)
        assertEquals(false, welcome.isPending)

        val decision = TogetherJson.json
            .decodeFromString(
                TogetherMessage.serializer(),
                File(fixturesDir(), "join_decision.json").readText(),
            ) as JoinDecision
        assertEquals(true, decision.approved)
        assertEquals("p-guest", decision.participantId)
    }
}
