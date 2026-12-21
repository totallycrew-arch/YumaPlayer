/*
 * YumaPlayer (2026) | GPL-3.0 License | Contributors: see git history
 */

package moe.rukamori.archivetune.together

import kotlin.math.abs

data class TogetherPlaybackSample(
    val anchorKey: String,
    val isPlaying: Boolean,
    val repeatMode: Int,
    val shuffleEnabled: Boolean,
    val queueSignature: String,
    val positionMs: Long,
)

/**
 * Host-side detector for playback intent changes. Periodic broadcasts sample
 * the local player; only a real discontinuity (track/queue change, play/pause,
 * repeat/shuffle, or a seek that jumps away from extrapolated progress) bumps
 * the revision guests use to distinguish intent from network delay.
 */
class TogetherHostRevisionTracker(
    private val positionJumpThresholdMs: Long = 1_500L,
) {
    private var lastSample: TogetherPlaybackSample? = null
    private var lastSampleAtElapsedMs: Long = 0L
    private var currentRevision: Long = 0L

    fun observe(
        sample: TogetherPlaybackSample,
        nowElapsedMs: Long,
    ): Long {
        val previous = lastSample
        val discontinuity =
            if (previous == null) {
                true
            } else {
                val extrapolated =
                    if (previous.isPlaying && sample.isPlaying) {
                        previous.positionMs + (nowElapsedMs - lastSampleAtElapsedMs).coerceAtLeast(0L)
                    } else {
                        previous.positionMs
                    }
                previous.anchorKey != sample.anchorKey ||
                    previous.isPlaying != sample.isPlaying ||
                    previous.repeatMode != sample.repeatMode ||
                    previous.shuffleEnabled != sample.shuffleEnabled ||
                    previous.queueSignature != sample.queueSignature ||
                    abs(sample.positionMs - extrapolated) > positionJumpThresholdMs
            }
        if (discontinuity) currentRevision += 1L
        lastSample = sample
        lastSampleAtElapsedMs = nowElapsedMs
        return currentRevision
    }

    fun reset() {
        lastSample = null
        lastSampleAtElapsedMs = 0L
        currentRevision = 0L
    }
}
