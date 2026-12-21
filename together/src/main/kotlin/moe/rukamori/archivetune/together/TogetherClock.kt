/*
 * YumaPlayer (2026) | Modified work by MuwMix
 * ArchiveTune (2026) | Original work by © Rukamori
 * GPL-3.0 License | Contributors: see git history
 */

package moe.rukamori.archivetune.together

import kotlin.math.absoluteValue

/**
 * Default monotonic millisecond source for together sync math (RTT, pong offsets,
 * heartbeats). JVM devices use [System.nanoTime]; Android callers pass
 * `SystemClock.elapsedRealtime()` instead so device sleep keeps counting, preserving
 * the pre-port behavior. Every timestamp compared within one process must come from
 * the same source; cross-device comparisons go through [TogetherClock] offsets.
 */
val DefaultElapsedRealtimeMs: () -> Long = { System.nanoTime() / 1_000_000L }

data class TogetherClockSnapshot(
    val estimatedOffsetMs: Long = 0L,
    val estimatedRttMs: Long = 0L,
    val hasSample: Boolean = false,
)

class TogetherClock {
    private var offsetMs: Double = 0.0
    private var rttMs: Double = 0.0
    private var bestRttMs: Double = 0.0
    private var bestOffsetMs: Double = 0.0
    private var hasSample: Boolean = false

    fun onPong(
        sentAtElapsedMs: Long,
        receivedAtElapsedMs: Long,
        serverElapsedMs: Long,
    ): TogetherClockSnapshot {
        val rtt = (receivedAtElapsedMs - sentAtElapsedMs).coerceAtLeast(0L)
        val mid = sentAtElapsedMs + rtt / 2L
        val newOffset = (serverElapsedMs - mid).toDouble()

        val rttAlpha = 0.15
        val offsetAlpha = if (newOffset.absoluteValue > 1500.0) 0.6 else 0.2

        rttMs = if (!hasSample) rtt.toDouble() else rttMs + (rtt - rttMs) * rttAlpha
        offsetMs = if (!hasSample) newOffset else offsetMs + (newOffset - offsetMs) * offsetAlpha
        // On congested links most samples are inflated by queuing delay; the
        // lowest-RTT sample is the least biased clock-offset estimate.
        if (!hasSample || rtt <= bestRttMs) {
            bestRttMs = rtt.toDouble()
            bestOffsetMs = newOffset
        }
        hasSample = true

        return snapshot()
    }

    /** Forget learned offsets (e.g. a relay restart makes old samples invalid). */
    fun reset() {
        offsetMs = 0.0
        rttMs = 0.0
        bestRttMs = 0.0
        bestOffsetMs = 0.0
        hasSample = false
    }

    fun snapshot(): TogetherClockSnapshot =
        TogetherClockSnapshot(
            estimatedOffsetMs = (if (hasSample) bestOffsetMs else offsetMs).toLong(),
            estimatedRttMs = rttMs.toLong(),
            hasSample = hasSample,
        )
}
