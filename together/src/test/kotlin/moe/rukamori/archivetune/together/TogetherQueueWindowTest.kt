/*
 * YumaPlayer (2026) | GPL-3.0 License | Contributors: see git history
 */
package moe.rukamori.archivetune.together

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class TogetherQueueWindowTest {

    private fun track(id: String, instanceId: String = "") =
        TogetherTrack(id = id, title = "Track $id", artists = listOf("Artist"), durationSec = 200, instanceId = instanceId)

    @Test
    fun buildAroundCapsBehindAndAheadWithAbsoluteWindowStart() {
        val tracks = (0 until 50).map { track("t$it") }
        val window = TogetherQueueWindowBuilder.around(tracks, currentIndex = 25)
        assertEquals(TogetherPlaybackSync.QueueWindowBehind + 1 + TogetherPlaybackSync.QueueWindowAhead, window.tracks.size)
        assertEquals(10, window.windowStartIndex)
        assertEquals(15, window.currentIndex)
        assertEquals("t10", window.tracks.first().id)
        assertEquals("t25", window.tracks[window.currentIndex].id)
        assertEquals("t40", window.tracks.last().id)
    }

    @Test
    fun buildAroundClampsAtQueueEdgesAndEmptyQueue() {
        val empty = TogetherQueueWindowBuilder.around(emptyList(), 3)
        assertEquals(TogetherQueueWindow(emptyList(), 0, 0), empty)

        val tracks = (0 until 5).map { track("t$it") }
        val start = TogetherQueueWindowBuilder.around(tracks, 0)
        assertEquals(0, start.windowStartIndex)
        assertEquals(0, start.currentIndex)
        assertEquals(5, start.tracks.size)

        val end = TogetherQueueWindowBuilder.around(tracks, 4)
        assertEquals(0, end.windowStartIndex)
        assertEquals(4, end.currentIndex)
    }

    @Test
    fun roomStateHelpersResolveAbsoluteCurrentIndexAndUpcoming() {
        val state =
            TogetherRoomState(
                sessionId = "s",
                hostId = "h",
                queue = listOf(track("a"), track("b"), track("c")),
                currentIndex = 1,
                windowStartIndex = 20,
            )
        assertEquals("b", state.currentTrack()?.id)
        assertEquals(21, state.currentAbsoluteIndex())
        assertEquals(listOf("c"), state.upcomingTracks().map { it.id })
    }

    @Test
    fun queueIdentityPrefersInstanceIdAndFallsBackToCanonicalTrackId() {
        val spotifyId = "dQw4w9WgXcQdQw4w9WgXcQ"
        assertEquals("uid-1", track("abc", "uid-1").queueIdentityKey())
        assertEquals(spotifyId, track("spotify:$spotifyId").queueIdentityKey())
        assertEquals(spotifyId, track("spotify:track:$spotifyId").queueIdentityKey())
        assertEquals("yt-raw-id", track("yt-raw-id").queueIdentityKey())
    }

    @Test
    fun mergerSlidesWindowIncrementallyWithoutRebuild() {
        val window =
            TogetherQueueWindow(
                tracks = listOf(track("c"), track("d"), track("e")),
                currentIndex = 0,
                windowStartIndex = 2,
            )
        val plan =
            TogetherQueueWindowMerger.plan(
                localBaseIndex = 0,
                localKeys = listOf("a", "b", "c"),
                window = window,
                queueUnchanged = true,
            )
        assertFalse(plan.rebuild)
        assertEquals(listOf(track("d"), track("e")), plan.appended)
        assertEquals(-1, plan.trimFromIndex)
        assertEquals(2, plan.localCurrentIndex)
    }

    @Test
    fun mergerTrimsTrailingEntriesThatLeaveTheWindow() {
        val window =
            TogetherQueueWindow(
                tracks = listOf(track("c"), track("d")),
                currentIndex = 0,
                windowStartIndex = 4,
            )
        val plan =
            TogetherQueueWindowMerger.plan(
                localBaseIndex = 2,
                localKeys = listOf("a", "b", "c", "d", "e"),
                window = window,
                queueUnchanged = true,
            )
        assertFalse(plan.rebuild)
        assertTrue(plan.appended.isEmpty())
        assertEquals(4, plan.trimFromIndex)
        assertEquals(2, plan.localCurrentIndex)
    }

    @Test
    fun mergerRebuildsOnQueueChangeMismatchOrNonOverlappingJump() {
        val window =
            TogetherQueueWindow(
                tracks = listOf(track("b"), track("c")),
                currentIndex = 0,
                windowStartIndex = 2,
            )
        assertTrue(
            TogetherQueueWindowMerger.plan(
                localBaseIndex = 0,
                localKeys = listOf("a", "b"),
                window = window,
                queueUnchanged = false,
            ).rebuild,
        )
        assertTrue(
            TogetherQueueWindowMerger.plan(
                localBaseIndex = 0,
                localKeys = listOf("a", "X"),
                window = window,
                queueUnchanged = true,
            ).rebuild,
        )
        assertTrue(
            TogetherQueueWindowMerger.plan(
                localBaseIndex = 0,
                localKeys = listOf("a", "b"),
                window = window.copy(windowStartIndex = 10),
                queueUnchanged = true,
            ).rebuild,
        )
        // Window reaching behind the local base (would need prepend) rebuilds.
        assertTrue(
            TogetherQueueWindowMerger.plan(
                localBaseIndex = 3,
                localKeys = listOf("d", "e"),
                window = window,
                queueUnchanged = true,
            ).rebuild,
        )
    }
}
