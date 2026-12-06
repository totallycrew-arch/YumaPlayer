/*
 * YumaPlayer (2026) | Modified work by MuwMix
 * ArchiveTune (2026) | Original work by © Rukamori
 * GPL-3.0 License | Contributors: see git history
 */

package moe.rukamori.archivetune.playback.listeners

import androidx.annotation.OptIn
import androidx.media3.common.Player
import androidx.media3.common.VideoSize
import androidx.media3.common.util.UnstableApi
import androidx.media3.exoplayer.analytics.AnalyticsListener
import androidx.media3.exoplayer.analytics.PlaybackStatsListener
import androidx.media3.exoplayer.source.LoadEventInfo
import androidx.media3.exoplayer.source.MediaLoadData
import moe.rukamori.archivetune.utils.reportException
import java.io.IOException

/**
 * Forwards analytics events to a [PlaybackStatsListener] while containing a known Media3 defect.
 *
 * Media3 records one [AnalyticsListener.EventTime] per event flag in the order the events actually
 * fire, but [PlaybackStatsListener] replays them in ascending flag order. `EVENT_TIMELINE_CHANGED`
 * (0) is therefore always applied before `EVENT_POSITION_DISCONTINUITY` (11), even when the
 * discontinuity happened first. Rebuilding the queue with `setMediaItems` + `prepare()` inside a
 * single main-loop turn — which the Together guest does the moment it joins a room — lets the
 * timeline change advance a session's `currentPlaybackStateStartTimeMs` past the discontinuity's
 * timestamp, so finishing that session trips
 * `checkArgument(eventTime.realtimeMs >= currentPlaybackStateStartTimeMs)` in
 * `PlaybackStatsTracker.updatePlaybackState`.
 *
 * [PlaybackStatsListener] is `final` and the assertion is still present in Media3 1.12.0-rc01, so
 * the defect can neither be overridden nor avoided by upgrading. Every other callback forwarded
 * here is a plain field write inside [PlaybackStatsListener] and cannot throw, which leaves
 * [onEvents] — the single entry point for all of its session bookkeeping — as the only place the
 * assertion can escape. Containing it there keeps playback alive and reports the failure instead of
 * killing the process. The offending session is already unregistered before the assertion fires, so
 * the listener recovers on the next batch of events.
 */
@OptIn(UnstableApi::class)
internal class CrashSafePlaybackStatsListener(
    private val delegate: PlaybackStatsListener,
) : AnalyticsListener {
    override fun onEvents(
        player: Player,
        events: AnalyticsListener.Events,
    ) {
        try {
            delegate.onEvents(player, events)
        } catch (error: IllegalArgumentException) {
            reportException(error)
        }
    }

    override fun onPositionDiscontinuity(
        eventTime: AnalyticsListener.EventTime,
        oldPosition: Player.PositionInfo,
        newPosition: Player.PositionInfo,
        reason: Int,
    ) = delegate.onPositionDiscontinuity(eventTime, oldPosition, newPosition, reason)

    override fun onDroppedVideoFrames(
        eventTime: AnalyticsListener.EventTime,
        droppedFrames: Int,
        elapsedMs: Long,
    ) = delegate.onDroppedVideoFrames(eventTime, droppedFrames, elapsedMs)

    override fun onLoadError(
        eventTime: AnalyticsListener.EventTime,
        loadEventInfo: LoadEventInfo,
        mediaLoadData: MediaLoadData,
        error: IOException,
        wasCanceled: Boolean,
    ) = delegate.onLoadError(eventTime, loadEventInfo, mediaLoadData, error, wasCanceled)

    override fun onDrmSessionManagerError(
        eventTime: AnalyticsListener.EventTime,
        error: Exception,
    ) = delegate.onDrmSessionManagerError(eventTime, error)

    override fun onBandwidthEstimate(
        eventTime: AnalyticsListener.EventTime,
        totalLoadTimeMs: Int,
        totalBytesLoaded: Long,
        bitrateEstimate: Long,
    ) = delegate.onBandwidthEstimate(eventTime, totalLoadTimeMs, totalBytesLoaded, bitrateEstimate)

    override fun onDownstreamFormatChanged(
        eventTime: AnalyticsListener.EventTime,
        mediaLoadData: MediaLoadData,
    ) = delegate.onDownstreamFormatChanged(eventTime, mediaLoadData)

    override fun onVideoSizeChanged(
        eventTime: AnalyticsListener.EventTime,
        videoSize: VideoSize,
    ) = delegate.onVideoSizeChanged(eventTime, videoSize)
}
