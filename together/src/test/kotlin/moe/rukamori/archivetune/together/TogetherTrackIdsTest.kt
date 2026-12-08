/*
 * YumaPlayer (2026) | GPL-3.0 License | Contributors: see git history
 */
package moe.rukamori.archivetune.together

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class TogetherTrackIdsTest {

    private val bareId = "3n3Ppam7vgaVa1iaRUc9LZ"
    private val youTubeId = "dQw4w9WgXcQ"

    @Test
    fun isSpotifyTrackId_acceptsOnlyBase62IdsOfTrackLength() {
        assertTrue(TogetherTrackIds.isSpotifyTrackId(bareId))
        assertTrue(TogetherTrackIds.isSpotifyTrackId("A1b2C3d4E5f6G7h8I9j0Kl"))
        assertFalse(TogetherTrackIds.isSpotifyTrackId(youTubeId))
        assertFalse(TogetherTrackIds.isSpotifyTrackId("${bareId}!"))
        assertFalse(TogetherTrackIds.isSpotifyTrackId("éééééééééééééééééééééé")) // 22 non-ASCII letters
        assertFalse(TogetherTrackIds.isSpotifyTrackId(""))
        assertFalse(TogetherTrackIds.isSpotifyTrackId(null))
    }

    @Test
    fun cleanSpotifyId_returnsTheIdForEverySpotifyWireForm() {
        assertEquals(bareId, TogetherTrackIds.cleanSpotifyId(bareId))
        assertEquals(bareId, TogetherTrackIds.cleanSpotifyId("spotify:$bareId"))
        assertEquals(bareId, TogetherTrackIds.cleanSpotifyId("spotify:track:$bareId"))
        assertEquals(bareId, TogetherTrackIds.cleanSpotifyId("  spotify:$bareId  "))
        assertNull(TogetherTrackIds.cleanSpotifyId(youTubeId))
        assertNull(TogetherTrackIds.cleanSpotifyId("spotify:local:abc"))
        assertNull(TogetherTrackIds.cleanSpotifyId(""))
        assertNull(TogetherTrackIds.cleanSpotifyId(null))
    }

    @Test
    fun localMediaId_mapsSpotifyIdsOntoThePlaceholderForm() {
        assertEquals("spotify:$bareId", TogetherTrackIds.localMediaId(bareId))
        assertEquals("spotify:$bareId", TogetherTrackIds.localMediaId("spotify:$bareId"))
        assertEquals("spotify:$bareId", TogetherTrackIds.localMediaId("spotify:track:$bareId"))
        assertEquals("spotify:$bareId", TogetherTrackIds.localMediaId("  $bareId  "))
    }

    @Test
    fun localMediaId_keepsYouTubeAndOtherIdsVerbatim() {
        assertEquals(youTubeId, TogetherTrackIds.localMediaId(youTubeId))
        assertEquals("spotify:local:abc", TogetherTrackIds.localMediaId("spotify:local:abc"))
        assertEquals("", TogetherTrackIds.localMediaId(""))
    }

    @Test
    fun canonical_comparesTrackIdentityAcrossWireForms() {
        assertEquals(bareId, TogetherTrackIds.canonical(bareId))
        assertEquals(bareId, TogetherTrackIds.canonical("spotify:$bareId"))
        assertEquals(bareId, TogetherTrackIds.canonical("spotify:track:$bareId"))
        assertEquals(youTubeId, TogetherTrackIds.canonical(youTubeId))
        assertEquals("", TogetherTrackIds.canonical(null))
        assertEquals("", TogetherTrackIds.canonical("  "))
    }

    @Test
    fun matches_acceptsEveryFormOfTheSameTrack() {
        assertTrue(TogetherTrackIds.matches(bareId, "spotify:$bareId"))
        assertTrue(TogetherTrackIds.matches("spotify:track:$bareId", "spotify:$bareId"))
        assertTrue(TogetherTrackIds.matches(youTubeId, youTubeId))
        assertFalse(TogetherTrackIds.matches(bareId, youTubeId))
        assertFalse(TogetherTrackIds.matches(null, null))
        assertFalse(TogetherTrackIds.matches("", ""))
        assertFalse(TogetherTrackIds.matches("  ", null))
    }
}
