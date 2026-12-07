package moe.rukamori.archivetune.together

import java.io.IOException
import java.net.ConnectException
import java.net.SocketTimeoutException
import java.net.UnknownHostException
import javax.net.ssl.SSLHandshakeException
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

class TogetherOnlineErrorsTest {

    @Test
    fun classify_api404_mapsToSessionNotFound() {
        val kind = classifyOnlineError(TogetherOnlineApiException("Session not found", statusCode = 404))
        assertEquals(TogetherOnlineErrorKind.SessionNotFound, kind)
    }

    @Test
    fun classify_api5xx_mapsToServerError() {
        val kind = classifyOnlineError(TogetherOnlineApiException("Server error (503)", statusCode = 503))
        assertEquals(TogetherOnlineErrorKind.ServerError, kind)
    }

    @Test
    fun classify_api4xxWithMessage_keepsOwnMessage() {
        val kind = classifyOnlineError(TogetherOnlineApiException("Unauthorized", statusCode = 401))
        assertEquals(TogetherOnlineErrorKind.WithMessage("Unauthorized"), kind)
    }

    @Test
    fun classify_apiWithBlankMessage_keepsMessageVerbatim() {
        // The Android behavior this replaces used `t.message ?: generic`, so a blank
        // message passes through as-is rather than falling back to Unknown.
        val kind = classifyOnlineError(TogetherOnlineApiException("", statusCode = null))
        assertEquals(TogetherOnlineErrorKind.WithMessage(""), kind)
    }

    @Test
    fun classify_apiFailure_neverInspectsCauseChain() {
        // API failures are classified by status/message only — the cause chain must not
        // turn a handled API error into a transport category.
        val wrapped = TogetherOnlineApiException("", statusCode = null, cause = SocketTimeoutException("slow"))
        assertEquals(TogetherOnlineErrorKind.WithMessage(""), classifyOnlineError(wrapped))
    }

    @Test
    fun classify_unknownHostRoot_mapsToServerUnreachable() {
        val kind = classifyOnlineError(UnknownHostException("relay.example.com"))
        assertEquals(TogetherOnlineErrorKind.ServerUnreachable, kind)
    }

    @Test
    fun classify_nestedConnectException_mapsToServerUnreachable() {
        val nested = RuntimeException("connect", ConnectException("Connection refused"))
        assertEquals(TogetherOnlineErrorKind.ServerUnreachable, classifyOnlineError(nested))
    }

    @Test
    fun classify_socketTimeoutRoot_mapsToTimedOut() {
        val nested = IOException("read failed", SocketTimeoutException("timeout"))
        assertEquals(TogetherOnlineErrorKind.TimedOut, classifyOnlineError(nested))
    }

    @Test
    fun classify_sslHandshakeRoot_mapsToServerUnreachable() {
        val nested = RuntimeException(SSLHandshakeException("handshake"))
        assertEquals(TogetherOnlineErrorKind.ServerUnreachable, classifyOnlineError(nested))
    }

    @Test
    fun classify_genericFailure_mapsToUnknown() {
        assertEquals(TogetherOnlineErrorKind.Unknown, classifyOnlineError(IllegalStateException("boom")))
    }

    @Test
    fun classify_withMessage_isDataClassCarryingText() {
        val kind = classifyOnlineError(TogetherOnlineApiException("Too many requests", statusCode = 429))
        assertTrue(kind is TogetherOnlineErrorKind.WithMessage)
        assertEquals("Too many requests", (kind as TogetherOnlineErrorKind.WithMessage).message)
    }
}
