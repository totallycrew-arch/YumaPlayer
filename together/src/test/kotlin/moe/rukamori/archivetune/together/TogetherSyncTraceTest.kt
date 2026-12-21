/*
 * YumaPlayer (2026) | GPL-3.0 License | Contributors: see git history
 *
 * Deterministic trace simulations of the v2 host→guest sync pipeline under
 * latency, jitter, burst delivery and dropouts. Pure logic only: the same
 * TogetherPlaybackSync / TogetherHostRevisionTracker rules the clients run.
 */
package moe.rukamori.archivetune.together

import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test
import kotlin.math.abs
import kotlin.random.Random

class TogetherSyncTraceTest {

    private class Link(
        seed: Int,
        private val baseLatencyMs: Long,
        private val jitterMs: Long,
        private val dropEvery: Int,
        private val burstEvery: Int,
    ) {
        private val random = Random(seed)
        private val damaged = mutableListOf<Long>()
        private var sent = 0

        /** Returns arrival time, or null when dropped. Bursts add extra queuing delay. */
        fun send(sentAtMs: Long): Long? {
            sent++
            if (dropEvery > 0 && sent % dropEvery == 0) return null
            var delay = baseLatencyMs + random.nextLong(-jitterMs, jitterMs + 1)
            if (burstEvery > 0 && sent % burstEvery == 0) delay += 1_500L
            damaged += delay
            return sentAtMs + delay.coerceAtLeast(1L)
        }
    }

    private data class Snapshot(
        val revision: Long,
        val sentAtServerMs: Long,
        val state: TogetherRoomState,
    )

    private class SimulatedGuest {
        private val clock = TogetherClockSnapshot(estimatedOffsetMs = 0L, hasSample = true)
        private var lastRevision = -1L
        private var lastHostId = ""
        private var lastSentAtServerMs = 0L
        private var lastElapsed = 0L
        private var positionMs = 0L
        private var playing = false
        private var initialized = false
        var hardSeeks = 0
        var hardSeekTimes = mutableListOf<Long>()
        var speedChanges = 0
        var appliedStates = 0

        /** Advances the guest's local playback to [nowMs]. */
        private fun advanceLocal(nowMs: Long) {
            if (!initialized) return
            val delta = (nowMs - lastElapsed).coerceAtLeast(0L)
            if (playing) positionMs += delta
            lastElapsed = nowMs
        }

        fun receive(snapshot: Snapshot, arrivalMs: Long, canAdjustSpeed: Boolean) {
            advanceLocal(arrivalMs)
            val state = snapshot.state
            val stale =
                TogetherPlaybackSync.isStaleState(
                    state = state,
                    lastRevision = lastRevision,
                    lastHostId = lastHostId,
                    lastSentAtServerMs = lastSentAtServerMs,
                    lastSentAtElapsedRealtimeMs = lastElapsed,
                )
            if (stale) return
            val discontinuity =
                TogetherPlaybackSync.isDiscontinuity(
                    state = state,
                    lastRevision = lastRevision,
                    lastHostId = lastHostId,
                    force = false,
                )
            lastRevision = state.revision
            lastHostId = state.hostId
            lastSentAtServerMs = state.sentAtServerMs
            appliedStates++

            val target =
                TogetherPlaybackSync.targetPositionMs(
                    state = state,
                    isOnlineSession = true,
                    clockSnapshot = clock,
                    nowElapsedRealtimeMs = arrivalMs,
                )
            if (!initialized || discontinuity) {
                if (!initialized || abs(positionMs - target) > 150L) {
                    positionMs = target
                    hardSeeks++
                    hardSeekTimes += arrivalMs
                }
                playing = state.isPlaying
                initialized = true
                return
            }
            // Progress-only snapshot: drift correction with the v2 deadband.
            playing = state.isPlaying
            when (TogetherPlaybackSync.driftAction(positionMs, target, state.isPlaying, canAdjustSpeed)) {
                is TogetherDriftAction.Seek -> {
                    positionMs = target
                    hardSeeks++
                    hardSeekTimes += arrivalMs
                }
                is TogetherDriftAction.AdjustSpeed -> speedChanges++
                TogetherDriftAction.ResetSpeed -> Unit
                TogetherDriftAction.None -> Unit
            }
        }

        fun position(nowMs: Long): Long {
            advanceLocal(nowMs)
            return positionMs
        }
    }

    @Test
    fun progressHeartbeatsOverLossyJitteryLinkNeverHardSeek() {
        val link = Link(seed = 42, baseLatencyMs = 80, jitterMs = 40, dropEvery = 6, burstEvery = 9)
        val guest = SimulatedGuest()
        val host = TogetherHostRevisionTracker()
        data class InFlight(val arrivalMs: Long, val snapshot: Snapshot)
        val inFlight = mutableListOf<InFlight>()
        var hostPosition = 0L
        var nextSendAt = 0L
        for (now in 0..90_000L step 10L) {
            if (now % TogetherPlaybackSync.HostPollIntervalMs == 0L) {
                if (now > 0) hostPosition += TogetherPlaybackSync.HostPollIntervalMs
                val revision =
                    host.observe(
                        TogetherPlaybackSample(
                            anchorKey = "track-a",
                            isPlaying = true,
                            repeatMode = 0,
                            shuffleEnabled = false,
                            queueSignature = "queue-1",
                            positionMs = hostPosition,
                        ),
                        nowElapsedMs = now,
                    )
                if (revision > 1L || now >= nextSendAt) {
                    val state =
                        TogetherRoomState(
                            sessionId = "s",
                            hostId = "h",
                            queue = listOf(TogetherTrack(id = "a", title = "A", instanceId = "uid-a")),
                            isPlaying = true,
                            positionMs = hostPosition,
                            revision = revision,
                            sentAtServerMs = now,
                        )
                    val arrival = link.send(now)
                    if (arrival != null) inFlight += InFlight(arrival, Snapshot(revision, now, state))
                    nextSendAt = now + TogetherPlaybackSync.IdleBroadcastIntervalMs
                }
            }
            val ready = inFlight.filter { it.arrivalMs <= now }.sortedBy { it.snapshot.sentAtServerMs }
            for (item in ready) {
                guest.receive(item.snapshot, arrivalMs = item.arrivalMs, canAdjustSpeed = true)
            }
            inFlight.removeAll(ready.toSet())
        }
        // Only the very first application is allowed to seek; progress frames drift softly.
        assertEquals(1, guest.hardSeeks)
        assertTrue("guest stayed roughly in sync: ${guest.position(90_000L)}", abs(guest.position(90_000L) - hostPosition) < 2_500L)
        assertTrue(guest.appliedStates > 10)
    }

    @Test
    fun droppedHostLinkFreewheelsThenIntentChangeSnapsHard() {
        val host = TogetherHostRevisionTracker()
        val guest = SimulatedGuest()
        val clock = TogetherClockSnapshot(estimatedOffsetMs = 0L, hasSample = true)
        var hostPosition = 0L
        var revision =
            host.observe(
                TogetherPlaybackSample("a", true, 0, false, "q", 0),
                nowElapsedMs = 0,
            )
        val initial =
            TogetherRoomState(
                sessionId = "s",
                hostId = "h",
                queue = listOf(TogetherTrack(id = "a", title = "A")),
                isPlaying = true,
                positionMs = 0,
                revision = revision,
                sentAtServerMs = 0,
            )
        guest.receive(Snapshot(revision, 0, initial), arrivalMs = 0, canAdjustSpeed = true)
        assertEquals(1, guest.hardSeeks)

        // Host link dies at t=1000. Guest keeps playing on its own timeline.
        hostPosition = 1_000L
        val beforeOutage = guest.position(1_000L)
        val afterOutage = guest.position(41_000L)
        assertEquals(beforeOutage + 40_000L, afterOutage)

        // Host recovers at t=42_000 after pausing at 3_000 ms (revision bump).
        revision = host.observe(TogetherPlaybackSample("a", false, 0, false, "q", 42_000), 42_000)
        assertTrue(revision > 1L)
        val paused =
            TogetherRoomState(
                sessionId = "s",
                hostId = "h",
                queue = listOf(TogetherTrack(id = "a", title = "A")),
                isPlaying = false,
                positionMs = 3_000L,
                revision = revision,
                sentAtServerMs = 42_000L,
            )
        guest.receive(Snapshot(revision, 42_000, paused), arrivalMs = 42_100, canAdjustSpeed = true)
        assertEquals(2, guest.hardSeeks)
        assertEquals(3_000L + 0L, guest.position(42_100L))
        assertTrue(clock.hasSample)
    }

    @Test
    fun pausedGuestNeverSeeksForStaleProgressHeartbeats() {
        val state =
            TogetherRoomState(
                sessionId = "s",
                hostId = "h",
                queue = listOf(TogetherTrack(id = "a", title = "A")),
                isPlaying = false,
                positionMs = 10_000L,
                revision = 4,
                sentAtServerMs = 5_000L,
            )
        val target =
            TogetherPlaybackSync.targetPositionMs(
                state,
                isOnlineSession = true,
                clockSnapshot = TogetherClockSnapshot(hasSample = true),
                nowElapsedRealtimeMs = 30_000L,
            )
        assertEquals(10_000L, target)
        assertEquals(
            TogetherDriftAction.None,
            TogetherPlaybackSync.driftAction(10_000L, target, isPlaying = false, canAdjustSpeed = true),
        )
    }
}
