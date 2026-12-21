/*
 * ArchiveTune (2026)
 * (c) Rukamori - github.com/rukamori
 * GPL-3.0 License | Contributors: see git history
 * Do not remove or alter this notice. - Per GPL-3.0 Section 4 & Section 5
 */

package moe.rukamori.archivetune.together

import kotlin.math.abs

sealed interface TogetherDriftAction {
    data object None : TogetherDriftAction

    data class AdjustSpeed(
        val speed: Float,
    ) : TogetherDriftAction

    data object ResetSpeed : TogetherDriftAction

    data class Seek(
        val targetPositionMs: Long,
    ) : TogetherDriftAction
}

object TogetherPlaybackSync {
    /** How often a host samples the local player looking for intent changes. */
    const val HostPollIntervalMs = 200L

    /** Progress-only heartbeat cadence while the host's intent is unchanged. */
    const val IdleBroadcastIntervalMs = 2_000L

    const val QueueWindowBehind = 15
    const val QueueWindowAhead = 15

    /** Guest reconnect grace while the relay keeps the room alive for the host. */
    const val ReconnectGraceMs = 150_000L

    private const val OnlineEstimatedDeliveryMs = 350L
    private const val MaxRemoteAgeMs = 10_000L
    private const val LanPlayingSeekThresholdMs = 700L
    private const val OnlinePlayingSeekThresholdMs = 1_200L
    private const val PausedSeekThresholdMs = 150L
    private const val EchoSuppressionMs = 700L

    /** Progress-only snapshots below this drift do not touch playback at all. */
    const val SoftDriftStartMs = 300L

    /** Once inside this band a speed nudge is returned to 1.0x. */
    const val SoftDriftStopMs = 150L

    /** Above this drift a single hard seek is preferable to a long speed nudge. */
    const val HardSeekThresholdMs = 3_000L

    /** Maximum playback-rate change used for gentle catch-up. */
    const val MaxSpeedNudge = 0.03f

    fun isStaleRoomState(
        sentAtElapsedRealtimeMs: Long,
        lastAppliedSentAtElapsedRealtimeMs: Long,
        force: Boolean,
    ): Boolean =
        !force &&
            sentAtElapsedRealtimeMs > 0L &&
            lastAppliedSentAtElapsedRealtimeMs > 0L &&
            sentAtElapsedRealtimeMs <= lastAppliedSentAtElapsedRealtimeMs

    fun echoSuppressionUntil(nowElapsedRealtimeMs: Long): Long = nowElapsedRealtimeMs + EchoSuppressionMs

    /**
     * How long ago the host sampled this state, in milliseconds. Protocol v2
     * states carry [TogetherRoomState.sentAtServerMs] in relay-server time so
     * the guest can compute the real age even when the frame was delayed for
     * seconds on a congested link. Older states fall back to the previous
     * estimates.
     */
    fun deliveryAgeMs(
        state: TogetherRoomState,
        isOnlineSession: Boolean,
        clockSnapshot: TogetherClockSnapshot?,
        nowElapsedRealtimeMs: Long,
    ): Long {
        val syncedClock = clockSnapshot?.takeIf { it.hasSample }
        if (state.sentAtServerMs > 0L && syncedClock != null) {
            val estimatedServerNow = nowElapsedRealtimeMs + syncedClock.estimatedOffsetMs
            return (estimatedServerNow - state.sentAtServerMs).coerceIn(0L, MaxRemoteAgeMs)
        }
        // LAN only: the host *is* the clock server, so its sentAtElapsedRealtimeMs
        // shares the clock source with heartbeat_pong.
        if (!isOnlineSession && syncedClock != null && state.sentAtElapsedRealtimeMs > 0L) {
            val hostSampleNow = state.sentAtElapsedRealtimeMs + syncedClock.estimatedOffsetMs
            return (nowElapsedRealtimeMs - hostSampleNow).coerceIn(0L, MaxRemoteAgeMs)
        }
        // Online states without a server timestamp (v1 or before the first
        // pong) keep the old fixed estimate until the clock settles.
        return OnlineEstimatedDeliveryMs
    }

    fun targetPositionMs(
        state: TogetherRoomState,
        isOnlineSession: Boolean,
        clockSnapshot: TogetherClockSnapshot?,
        nowElapsedRealtimeMs: Long,
    ): Long {
        val basePosition = state.positionMs.coerceAtLeast(0L)
        if (!state.isPlaying) return basePosition
        return (basePosition + deliveryAgeMs(state, isOnlineSession, clockSnapshot, nowElapsedRealtimeMs))
            .coerceAtLeast(0L)
    }

    fun needsQueueRebuild(
        desiredHash: String,
        desiredIds: List<String>,
        localHash: String,
        localIds: List<String>,
    ): Boolean =
        desiredIds.isNotEmpty() &&
            if (desiredHash.isNotBlank()) {
                desiredHash != localHash
            } else {
                desiredIds != localIds
            }

    fun shouldSeekForDrift(
        currentPositionMs: Long,
        targetPositionMs: Long,
        isPlaying: Boolean,
        isOnlineSession: Boolean,
    ): Boolean {
        val threshold =
            when {
                !isPlaying -> PausedSeekThresholdMs
                isOnlineSession -> OnlinePlayingSeekThresholdMs
                else -> LanPlayingSeekThresholdMs
            }
        return abs(currentPositionMs - targetPositionMs) > threshold
    }

    /**
     * Decision for a progress-only snapshot (same host revision). Returns
     * [TogetherDriftAction.None] inside the deadband, a small speed nudge for
     * ordinary drift, and a single hard seek only when the gap is too large to
     * close smoothly. Never used for intent changes — those snap immediately.
     * Never corrects while the local player is buffering.
     */
    fun driftAction(
        currentPositionMs: Long,
        targetPositionMs: Long,
        isPlaying: Boolean,
        canAdjustSpeed: Boolean,
        isBuffering: Boolean = false,
    ): TogetherDriftAction {
        if (!isPlaying || isBuffering) return TogetherDriftAction.None
        val drift = targetPositionMs - currentPositionMs
        val magnitude = abs(drift)
        if (magnitude >= HardSeekThresholdMs) return TogetherDriftAction.Seek(targetPositionMs)
        if (magnitude <= SoftDriftStopMs) return TogetherDriftAction.ResetSpeed
        if (magnitude < SoftDriftStartMs) return TogetherDriftAction.None
        if (!canAdjustSpeed) return TogetherDriftAction.None
        val sign = if (drift > 0) 1f else -1f
        return TogetherDriftAction.AdjustSpeed(1f + sign * MaxSpeedNudge)
    }

    /**
     * V2 ordering check: a state is stale when it belongs to the same host and
     * carries an older intent revision, or the same revision but an older
     * sample timestamp. Legacy states without v2 fields fall back to the old
     * sentAtElapsedRealtimeMs comparison.
     */
    fun isStaleState(
        state: TogetherRoomState,
        lastRevision: Long,
        lastHostId: String,
        lastSentAtServerMs: Long,
        lastSentAtElapsedRealtimeMs: Long,
        force: Boolean = false,
    ): Boolean {
        if (force || lastRevision < 0L) return false
        if (state.hostId != lastHostId) return false
        if (lastRevision > 0L && state.revision > 0L) {
            if (state.revision < lastRevision) return true
            if (state.revision > lastRevision) return false
            if (state.sentAtServerMs > 0L && lastSentAtServerMs > 0L) {
                return state.sentAtServerMs <= lastSentAtServerMs
            }
            return isStaleRoomState(
                sentAtElapsedRealtimeMs = state.sentAtElapsedRealtimeMs,
                lastAppliedSentAtElapsedRealtimeMs = lastSentAtElapsedRealtimeMs,
                force = false,
            )
        }
        return isStaleRoomState(
            sentAtElapsedRealtimeMs = state.sentAtElapsedRealtimeMs,
            lastAppliedSentAtElapsedRealtimeMs = lastSentAtElapsedRealtimeMs,
            force = false,
        )
    }

    /** True when a state announces a playback/queue discontinuity that must be snapped to. */
    fun isDiscontinuity(
        state: TogetherRoomState,
        lastRevision: Long,
        lastHostId: String,
        force: Boolean,
    ): Boolean =
        force ||
            lastRevision < 0L ||
            state.hostId != lastHostId ||
            state.revision <= 0L ||
            state.revision != lastRevision
}
