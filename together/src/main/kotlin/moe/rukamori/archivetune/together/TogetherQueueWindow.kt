/*
 * YumaPlayer (2026) | GPL-3.0 License | Contributors: see git history
 */

package moe.rukamori.archivetune.together

data class TogetherQueueWindow(
    val tracks: List<TogetherTrack>,
    val currentIndex: Int,
    val windowStartIndex: Int,
)

/**
 * Identity key for an entry inside a window: the producer's stable queue entry
 * id when present, otherwise the canonical track id (legacy producers).
 */
fun TogetherTrack.queueIdentityKey(): String = instanceId.trim().ifBlank { TogetherTrackIds.canonical(id) }

object TogetherQueueWindowBuilder {
    /**
     * Bounded slice of the host queue around [currentIndex]: up to [maxBehind]
     * played items, the current item, and up to [maxAhead] upcoming items.
     * Absolute position is carried in [TogetherQueueWindow.windowStartIndex]
     * so a guest can merge a sliding window without rebuilding playback.
     */
    fun around(
        tracks: List<TogetherTrack>,
        currentIndex: Int,
        maxBehind: Int = TogetherPlaybackSync.QueueWindowBehind,
        maxAhead: Int = TogetherPlaybackSync.QueueWindowAhead,
    ): TogetherQueueWindow {
        if (tracks.isEmpty()) return TogetherQueueWindow(emptyList(), 0, 0)
        val safeCurrent = currentIndex.coerceIn(0, tracks.lastIndex)
        val start = (safeCurrent - maxBehind.coerceAtLeast(0)).coerceAtLeast(0)
        val end = (safeCurrent + maxAhead.coerceAtLeast(0) + 1).coerceAtMost(tracks.size)
        return TogetherQueueWindow(
            tracks = tracks.subList(start, end),
            currentIndex = safeCurrent - start,
            windowStartIndex = start,
        )
    }
}

/** The item the room is currently playing, or null for an empty window. */
fun TogetherRoomState.currentTrack(): TogetherTrack? = queue.getOrNull(currentIndex.coerceAtLeast(0))

/** Items strictly after the current item inside the received window. */
fun TogetherRoomState.upcomingTracks(): List<TogetherTrack> {
    val idx = currentIndex.coerceAtLeast(0)
    if (idx !in queue.indices) return emptyList()
    return queue.subList(idx + 1, queue.size)
}

/** Absolute queue index of the room's current item. */
fun TogetherRoomState.currentAbsoluteIndex(): Int = windowStartIndex.coerceAtLeast(0) + currentIndex.coerceAtLeast(0)

/**
 * Incremental merge of a sliding host window into the guest's local queue.
 * [appended] items go after the local tail, [trimFrom] (when >= 0) is the local
 * index from which trailing items fall outside the window. A [rebuild] tells
 * the guest to replace its queue with [TogetherQueueWindow] in one go (first
 * state, queue change, or a jump that no longer overlaps local history).
 */
data class TogetherQueueMergePlan(
    val rebuild: Boolean,
    val localBaseIndex: Int,
    val appended: List<TogetherTrack>,
    val trimFromIndex: Int,
    val localCurrentIndex: Int,
    val window: TogetherQueueWindow,
)

object TogetherQueueWindowMerger {
    fun plan(
        localBaseIndex: Int,
        localKeys: List<String>,
        window: TogetherQueueWindow,
        queueUnchanged: Boolean,
    ): TogetherQueueMergePlan {
        fun rebuild() =
            TogetherQueueMergePlan(
                rebuild = true,
                localBaseIndex = window.windowStartIndex,
                appended = emptyList(),
                trimFromIndex = -1,
                localCurrentIndex = window.currentIndex.coerceAtLeast(0),
                window = window,
            )

        if (window.tracks.isEmpty()) return rebuild()
        if (!queueUnchanged || localBaseIndex < 0 || localKeys.isEmpty()) return rebuild()

        val localEnd = localBaseIndex + localKeys.size
        val windowStart = window.windowStartIndex.coerceAtLeast(0)
        val windowEnd = windowStart + window.tracks.size

        // Window reaching behind our local base would need a prepend; treat it
        // as a one-time rebuild rather than shifting the live player indices.
        if (windowStart < localBaseIndex) return rebuild()
        val overlapStart = windowStart
        val overlapEnd = minOf(localEnd, windowEnd)
        if (overlapStart >= overlapEnd) return rebuild()

        for (abs in overlapStart until overlapEnd) {
            val localKey = localKeys[abs - localBaseIndex]
            val remoteKey = window.tracks[abs - windowStart].queueIdentityKey()
            if (localKey != remoteKey) return rebuild()
        }

        val appended =
            if (localEnd < windowEnd) {
                window.tracks.subList((localEnd - windowStart).coerceAtLeast(0), window.tracks.size)
            } else {
                emptyList()
            }
        val trimFrom = if (localEnd > windowEnd) (windowEnd - localBaseIndex).coerceAtLeast(0) else -1
        val localCurrentIndex = windowStart + window.currentIndex.coerceAtLeast(0) - localBaseIndex
        val resultingSize = localKeys.size + appended.size - (if (trimFrom >= 0) localKeys.size - trimFrom else 0)
        if (localCurrentIndex !in 0 until resultingSize) return rebuild()

        return TogetherQueueMergePlan(
            rebuild = false,
            localBaseIndex = localBaseIndex,
            appended = appended,
            trimFromIndex = trimFrom,
            localCurrentIndex = localCurrentIndex,
            window = window,
        )
    }
}
