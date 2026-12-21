/*
 * YumaPlayer (2026) | GPL-3.0 License | Contributors: see git history
 */
package moe.rukamori.archivetune.together

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class TogetherPlaybackSyncV2Test {

    private fun state(
        hostId: String = "h",
        revision: Long = 1,
        sentAtServerMs: Long = 0,
        sentAtElapsedRealtimeMs: Long = 0,
        isPlaying: Boolean = true,
        positionMs: Long = 60_000,
    ) = TogetherRoomState(
        sessionId = "s",
        hostId = hostId,
        queue = listOf(TogetherTrack(id = "a", title = "A")),
        isPlaying = isPlaying,
        positionMs = positionMs,
        revision = revision,
        sentAtServerMs = sentAtServerMs,
        sentAtElapsedRealtimeMs = sentAtElapsedRealtimeMs,
    )

    @Test
    fun deliveryAgeUsesSyncedServerTimeWhenAvailable() {
        val clock = TogetherClockSnapshot(estimatedOffsetMs = 1_000L, hasSample = true)
        val age =
            TogetherPlaybackSync.deliveryAgeMs(
                state = state(sentAtServerMs = 10_000L),
                isOnlineSession = true,
                clockSnapshot = clock,
                nowElapsedRealtimeMs = 15_000L, // estimated server now = 16_000
            )
        assertEquals(6_000L, age)
    }

    @Test
    fun deliveryAgeClampsAndFallsBackUntilClockSettles() {
        val clock = TogetherClockSnapshot(estimatedOffsetMs = 0L, hasSample = true)
        assertEquals(
            0L,
            TogetherPlaybackSync.deliveryAgeMs(state(sentAtServerMs = 20_000L), true, clock, 10_000L),
        )
        assertEquals(
            10_000L,
            TogetherPlaybackSync.deliveryAgeMs(state(sentAtServerMs = 1_000L), true, clock, 50_000L),
        )
        assertEquals(
            350L,
            TogetherPlaybackSync.deliveryAgeMs(state(sentAtServerMs = 10_000L), true, null, 10_000L),
        )
        assertEquals(
            350L,
            TogetherPlaybackSync.deliveryAgeMs(
                state(sentAtServerMs = 10_000L),
                true,
                TogetherClockSnapshot(hasSample = false),
                10_000L,
            ),
        )
    }

    @Test
    fun lanDeliveryAgeUsesHostElapsedClockOffset() {
        val clock = TogetherClockSnapshot(estimatedOffsetMs = 5_000L, hasSample = true)
        val age =
            TogetherPlaybackSync.deliveryAgeMs(
                state = state(sentAtElapsedRealtimeMs = 10_000L),
                isOnlineSession = false,
                clockSnapshot = clock,
                nowElapsedRealtimeMs = 17_000L, // host sample maps to 15_000
            )
        assertEquals(2_000L, age)
    }

    @Test
    fun targetPositionExtrapolatesOnlyWhilePlaying() {
        val clock = TogetherClockSnapshot(estimatedOffsetMs = 0L, hasSample = true)
        val playing = state(sentAtServerMs = 10_000L, positionMs = 5_000L, isPlaying = true)
        assertEquals(
            7_000L,
            TogetherPlaybackSync.targetPositionMs(playing, true, clock, 12_000L),
        )
        assertEquals(
            5_000L,
            TogetherPlaybackSync.targetPositionMs(playing.copy(isPlaying = false), true, clock, 12_000L),
        )
    }

    @Test
    fun revisionOrderingDetectsStaleSnapshotsAndHostSwitches() {
        val older = state(revision = 2, sentAtServerMs = 1000)
        assertTrue(TogetherPlaybackSync.isStaleState(older, 3, "h", 2000, 0))
        assertFalse(TogetherPlaybackSync.isStaleState(older, 2, "h", 900, 0))
        // Same revision, older server timestamp: stale duplicate.
        assertTrue(TogetherPlaybackSync.isStaleState(older.copy(sentAtServerMs = 900), 2, "h", 1000, 0))
        // New revision updates the sample.
        assertFalse(TogetherPlaybackSync.isStaleState(older.copy(revision = 4), 3, "h", 2000, 0))
        // Host change resets the ordering.
        assertFalse(TogetherPlaybackSync.isStaleState(older, 10, "other", 9999, 0))
        // Legacy fallback without revisions.
        assertTrue(
            TogetherPlaybackSync.isStaleState(
                state(revision = 0, sentAtElapsedRealtimeMs = 100),
                0,
                "h",
                0,
                200,
            ),
        )
        assertFalse(TogetherPlaybackSync.isStaleState(older, 3, "h", 2000, 0, force = true))
    }

    @Test
    fun discontinuityOnlyOnRevisionHostOrFirstStateChange() {
        val current = state(revision = 5)
        assertFalse(TogetherPlaybackSync.isDiscontinuity(current, 5, "h", false))
        assertTrue(TogetherPlaybackSync.isDiscontinuity(current.copy(revision = 6), 5, "h", false))
        assertTrue(TogetherPlaybackSync.isDiscontinuity(current, 5, "h2", false))
        assertTrue(TogetherPlaybackSync.isDiscontinuity(current, -1, "h", false))
        assertTrue(TogetherPlaybackSync.isDiscontinuity(current, 5, "h", true))
        // Legacy (revision 0) states always reconcile as discontinuities.
        assertTrue(TogetherPlaybackSync.isDiscontinuity(current.copy(revision = 0), 0, "h", false))
    }

    @Test
    fun driftActionDeadbandSpeedNudgeResetAndHardSeek() {
        assertEquals(
            TogetherDriftAction.ResetSpeed,
            TogetherPlaybackSync.driftAction(100_000, 100_150, true, true),
        )
        assertEquals(
            TogetherDriftAction.None,
            TogetherPlaybackSync.driftAction(100_000, 100_250, true, true),
        )
        val speedUp = TogetherPlaybackSync.driftAction(100_000, 100_500, true, true)
        assertTrue(speedUp is TogetherDriftAction.AdjustSpeed)
        assertEquals(1.03f, (speedUp as TogetherDriftAction.AdjustSpeed).speed, 0.0001f)
        val slowDown = TogetherPlaybackSync.driftAction(100_500, 100_000, true, true)
        assertEquals(0.97f, (slowDown as TogetherDriftAction.AdjustSpeed).speed, 0.0001f)
        // Without speed capability small drift is left alone.
        assertEquals(
            TogetherDriftAction.None,
            TogetherPlaybackSync.driftAction(100_000, 100_500, true, false),
        )
        // Large gap seeks once.
        assertEquals(
            TogetherDriftAction.Seek(105_000),
            TogetherPlaybackSync.driftAction(100_000, 105_000, true, true),
        )
        // Never while paused or buffering.
        assertEquals(
            TogetherDriftAction.None,
            TogetherPlaybackSync.driftAction(100_000, 105_000, false, true),
        )
        assertEquals(
            TogetherDriftAction.None,
            TogetherPlaybackSync.driftAction(100_000, 105_000, true, true, isBuffering = true),
        )
    }

    @Test
    fun clockPrefersLowestRttSampleOverInflatedSamples() {
        val clock = TogetherClock()
        // Clean sample: client 1000, server 10050, rtt 100 -> offset 9000.
        clock.onPong(sentAtElapsedMs = 1000, receivedAtElapsedMs = 1100, serverElapsedMs = 10050)
        // Congested sample: rtt 2000 -> mid 2000, server 11000 -> biased offset 9000+? but rtt worse.
        clock.onPong(sentAtElapsedMs = 1000, receivedAtElapsedMs = 3000, serverElapsedMs = 11000)
        val snapshot = clock.snapshot()
        assertTrue(snapshot.hasSample)
        assertEquals(9000L, snapshot.estimatedOffsetMs)
        assertEquals(100L, snapshot.estimatedRttMs.coerceAtMost(100L))
        clock.reset()
        assertFalse(clock.snapshot().hasSample)
    }
}
