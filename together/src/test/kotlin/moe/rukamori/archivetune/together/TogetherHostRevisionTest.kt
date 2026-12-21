/*
 * YumaPlayer (2026) | GPL-3.0 License | Contributors: see git history
 */
package moe.rukamori.archivetune.together

import org.junit.Assert.assertEquals
import org.junit.Test

class TogetherHostRevisionTest {

    private fun sample(
        anchor: String = "a",
        playing: Boolean = true,
        repeat: Int = 0,
        shuffle: Boolean = false,
        queue: String = "q1",
        position: Long = 0L,
    ) = TogetherPlaybackSample(
        anchorKey = anchor,
        isPlaying = playing,
        repeatMode = repeat,
        shuffleEnabled = shuffle,
        queueSignature = queue,
        positionMs = position,
    )

    @Test
    fun progressHeartbeatsKeepTheSameRevision() {
        val tracker = TogetherHostRevisionTracker()
        val first = tracker.observe(sample(position = 1000), nowElapsedMs = 0)
        assertEquals(1L, first)
        // 2 seconds later, exactly where progress extrapolated to (plus small jitter).
        assertEquals(1L, tracker.observe(sample(position = 3000), nowElapsedMs = 2000))
        assertEquals(1L, tracker.observe(sample(position = 5060), nowElapsedMs = 4000))
        // Periodic accurate position reports never bump.
        assertEquals(1L, tracker.observe(sample(position = 9000), nowElapsedMs = 8000))
    }

    @Test
    fun playPauseAndTrackChangesBumpRevision() {
        val tracker = TogetherHostRevisionTracker()
        assertEquals(1L, tracker.observe(sample(position = 0), nowElapsedMs = 0))
        assertEquals(2L, tracker.observe(sample(playing = false, position = 500), nowElapsedMs = 500))
        // Paused position held steady does not bump again.
        assertEquals(2L, tracker.observe(sample(playing = false, position = 500), nowElapsedMs = 3000))
        assertEquals(3L, tracker.observe(sample(playing = false, position = 500, anchor = "b"), nowElapsedMs = 3500))
    }

    @Test
    fun repeatShuffleAndQueueStructuralChangesBumpRevision() {
        val tracker = TogetherHostRevisionTracker()
        tracker.observe(sample(), nowElapsedMs = 0)
        assertEquals(2L, tracker.observe(sample(repeat = 2, position = 1000), nowElapsedMs = 1000))
        assertEquals(3L, tracker.observe(sample(repeat = 2, shuffle = true, position = 2000), nowElapsedMs = 2000))
        assertEquals(4L, tracker.observe(sample(repeat = 2, shuffle = true, queue = "q2", position = 3000), nowElapsedMs = 3000))
    }

    @Test
    fun seeksBeyondThresholdBumpButSmallSkipsDoNot() {
        val tracker = TogetherHostRevisionTracker(positionJumpThresholdMs = 1500)
        tracker.observe(sample(position = 10_000), nowElapsedMs = 0)
        // 200 ms elapsed, 500 ms forward jump is a correction not a seek.
        assertEquals(1L, tracker.observe(sample(position = 10_500), nowElapsedMs = 200))
        // Jump > 1.5 s past extrapolation: seek.
        assertEquals(2L, tracker.observe(sample(position = 13_000), nowElapsedMs = 400))
    }

    @Test
    fun resetStartsOverAtRevisionOne() {
        val tracker = TogetherHostRevisionTracker()
        tracker.observe(sample(), nowElapsedMs = 0)
        tracker.observe(sample(playing = false), nowElapsedMs = 100)
        tracker.reset()
        assertEquals(1L, tracker.observe(sample(), nowElapsedMs = 200))
    }
}
