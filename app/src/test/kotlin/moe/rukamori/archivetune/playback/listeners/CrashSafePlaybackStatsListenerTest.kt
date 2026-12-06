/*
 * YumaPlayer (2026) | Modified work by MuwMix
 * ArchiveTune (2026) | Original work by © Rukamori
 * GPL-3.0 License | Contributors: see git history
 */

package moe.rukamori.archivetune.playback.listeners

import androidx.media3.common.Player
import androidx.media3.common.util.UnstableApi
import androidx.media3.exoplayer.analytics.AnalyticsListener
import androidx.media3.exoplayer.analytics.PlaybackStatsListener
import io.mockk.every
import io.mockk.mockk
import io.mockk.verify
import org.junit.Assert.assertThrows
import org.junit.Test

/**
 * Covers the contract of [CrashSafePlaybackStatsListener]: Media3's playback-stats assertion must be
 * contained, unrelated failures must still surface, and every forwarded callback must reach the
 * delegate so playback statistics keep being recorded.
 */
@OptIn(UnstableApi::class)
class CrashSafePlaybackStatsListenerTest {
    private val player = mockk<Player>()
    private val events = mockk<AnalyticsListener.Events>()
    private val delegate = mockk<PlaybackStatsListener>()
    private val guard = CrashSafePlaybackStatsListener(delegate)

    @Test
    fun onEvents_containsMedia3PlaybackStatsAssertion() {
        every { delegate.onEvents(player, events) } throws
            IllegalArgumentException("eventTime.realtimeMs >= currentPlaybackStateStartTimeMs")

        guard.onEvents(player, events)

        verify(exactly = 1) { delegate.onEvents(player, events) }
    }

    @Test
    fun onEvents_stillPropagatesUnrelatedFailures() {
        every { delegate.onEvents(player, events) } throws IllegalStateException("unrelated")

        assertThrows(IllegalStateException::class.java) { guard.onEvents(player, events) }
    }

    @Test
    fun onPositionDiscontinuity_isForwardedToDelegate() {
        val oldPosition = mockk<Player.PositionInfo>()
        val newPosition = mockk<Player.PositionInfo>()
        val eventTime = mockk<AnalyticsListener.EventTime>()
        every {
            delegate.onPositionDiscontinuity(eventTime, oldPosition, newPosition, Player.DISCONTINUITY_REASON_SEEK)
        } returns Unit

        guard.onPositionDiscontinuity(
            eventTime,
            oldPosition,
            newPosition,
            Player.DISCONTINUITY_REASON_SEEK,
        )

        verify(exactly = 1) {
            delegate.onPositionDiscontinuity(eventTime, oldPosition, newPosition, Player.DISCONTINUITY_REASON_SEEK)
        }
    }
}
