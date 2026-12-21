/*
 * YumaPlayer (2026) | Modified work by MuwMix
 * ArchiveTune (2026) | Original work by © Rukamori
 * GPL-3.0 License | Contributors: see git history
 */

package re.muwmix.yuma.playback.together

import android.os.SystemClock
import androidx.media3.common.PlaybackParameters
import androidx.media3.common.Player
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import moe.rukamori.archivetune.together.TogetherDriftAction
import moe.rukamori.archivetune.together.TogetherHostRevisionTracker
import moe.rukamori.archivetune.together.TogetherPlaybackSample
import moe.rukamori.archivetune.together.TogetherQueueWindow
import moe.rukamori.archivetune.together.TogetherQueueWindowBuilder
import moe.rukamori.archivetune.together.TogetherQueueWindowMerger
import moe.rukamori.archivetune.together.currentAbsoluteIndex
import moe.rukamori.archivetune.together.currentTrack
import moe.rukamori.archivetune.together.queueIdentityKey
import kotlin.math.abs
import re.muwmix.yuma.R
import re.muwmix.yuma.extensions.mediaItems
import re.muwmix.yuma.extensions.metadata
import re.muwmix.yuma.extensions.toMediaItem
import re.muwmix.yuma.playback.host.ServiceConfigCollector
import re.muwmix.yuma.playback.queues.ListQueue
import re.muwmix.yuma.playback.queues.Queue
import re.muwmix.yuma.spotify.SpotifyPlaceholders
import moe.rukamori.archivetune.together.AddTrackMode
import moe.rukamori.archivetune.together.ControlAction
import moe.rukamori.archivetune.together.TogetherPlaybackSync
import moe.rukamori.archivetune.together.TogetherRole
import moe.rukamori.archivetune.together.TogetherRoomSettings
import moe.rukamori.archivetune.together.TogetherRoomState
import moe.rukamori.archivetune.together.TogetherSessionState
import moe.rukamori.archivetune.together.TogetherTrack
import moe.rukamori.archivetune.together.TogetherTrackIds
import re.muwmix.yuma.utils.md5
// How long a guest's control request keeps attribution in the broadcast room state.
// Intent changes broadcast immediately on the next 200 ms host poll; the window
// limits misattribution if the host acts right after a guest.
private const val RemoteActionActorWindowMs = 2_000L

internal class ServiceTogetherCoordinator(
    private val configCollector: ServiceConfigCollector,
    private val playerProvider: () -> Player,
    private val delegate: Delegate,
) {
    interface Delegate {
        fun getString(resId: Int): String
        fun showTogetherNotice(message: String, key: String? = null)
        fun playNext(items: List<androidx.media3.common.MediaItem>)
        fun addToQueue(items: List<androidx.media3.common.MediaItem>)
        var suppressAutoPlayback: Boolean
        var currentQueue: Queue
        var queueTitle: String?
        fun getPendingGuestControl(): TogetherPendingGuestControl?
        fun clearPendingGuestControl()
    }

    @Volatile
    private var pendingActionActorId: String = ""

    @Volatile
    private var pendingActionAtElapsedMs: Long = 0L

    /**
     * Records who triggered the most recent remote-originated playback change (a guest's
     * control request) so the activity log can name them instead of always blaming the host.
     * [buildTogetherRoomState] attributes changes to this id while it is fresh.
     */
    fun noteRemoteAction(actorId: String) {
        pendingActionActorId = actorId
        pendingActionAtElapsedMs = SystemClock.elapsedRealtime()
    }

    private fun resolveActionActor(hostId: String): String {
        val actorId = pendingActionActorId
        val fresh =
            actorId.isNotBlank() &&
                SystemClock.elapsedRealtime() - pendingActionAtElapsedMs <= RemoteActionActorWindowMs
        return if (fresh) actorId else hostId
    }

    suspend fun applyHostControl(action: ControlAction) {
        withContext(Dispatchers.Main) {
            val player = playerProvider()
            when (action) {
                ControlAction.Play -> {
                    if (!player.playWhenReady) {
                        player.prepare()
                        player.playWhenReady = true
                    }
                }

                ControlAction.Pause -> {
                    if (player.playWhenReady) {
                        player.playWhenReady = false
                    }
                }

                is ControlAction.SeekTo -> {
                    player.seekTo(action.positionMs.coerceAtLeast(0L))
                    player.prepare()
                }

                ControlAction.SkipNext -> {
                    if (player.hasNextMediaItem()) {
                        player.seekToNext()
                        player.prepare()
                        player.playWhenReady = true
                    }
                }

                ControlAction.SkipPrevious -> {
                    if (player.hasPreviousMediaItem()) {
                        player.seekToPrevious()
                        player.prepare()
                        player.playWhenReady = true
                    }
                }

                is ControlAction.SeekToTrack -> {
                    val trackId = action.trackId.trim()
                    if (trackId.isNotBlank()) {
                        // Guests may echo the id in their own form (bare Spotify
                        // id from a Spicetify guest, placeholder from an Android
                        // one); match on the canonical track identity.
                        val idx =
                            player.mediaItems.indexOfFirst {
                                val metaId = it.metadata?.id
                                TogetherTrackIds.matches(it.mediaId, trackId) ||
                                    TogetherTrackIds.matches(metaId, trackId)
                            }
                        if (idx >= 0 && idx < player.mediaItemCount) {
                            player.seekTo(idx, action.positionMs.coerceAtLeast(0L))
                            player.prepare()
                        }
                    }
                }

                is ControlAction.SeekToIndex -> {
                    val idx = action.index.coerceAtLeast(0)
                    if (idx < player.mediaItemCount) {
                        player.seekTo(idx, action.positionMs.coerceAtLeast(0L))
                        player.prepare()
                    }
                }

                is ControlAction.SetRepeatMode -> {
                    if (player.repeatMode != action.repeatMode) {
                        player.repeatMode = action.repeatMode
                    }
                }

                is ControlAction.SetShuffleEnabled -> {
                    if (player.shuffleModeEnabled != action.shuffleEnabled) {
                        player.shuffleModeEnabled = action.shuffleEnabled
                    }
                }
            }
        }
    }

    suspend fun applyHostAddTrack(
        track: TogetherTrack,
        mode: AddTrackMode,
    ) {
        val metadata = track.toMediaMetadata()
        // A guest's track may be absent from this device's library; keep its
        // source metadata so placeholder resolution can still find a stream.
        SpotifyPlaceholders.register(listOf(metadata))
        val mediaItem = metadata.toMediaItem()
        withContext(Dispatchers.Main) {
            when (mode) {
                AddTrackMode.PLAY_NEXT -> delegate.playNext(listOf(mediaItem))
                AddTrackMode.ADD_TO_QUEUE -> delegate.addToQueue(listOf(mediaItem))
            }
        }
    }

    suspend fun buildTogetherRoomState(
        sessionId: String,
        hostId: String,
        sentAtServerMs: Long = 0L,
    ): TogetherRoomState =
        withContext(Dispatchers.Main) {
            val player = playerProvider()
            // Protocol v2: stable per-entry instance ids even with duplicate tracks.
            val occurrences = HashMap<String, Int>()
            val tracks =
                player.mediaItems.mapNotNull { it.metadata }.map { meta ->
                    val occurrence = occurrences.merge(meta.id, 1, Int::plus) ?: 1
                    TogetherTrack(
                        id = meta.id,
                        title = meta.title,
                        artists = meta.artists.map { it.name },
                        durationSec = meta.duration,
                        thumbnailUrl = meta.thumbnailUrl,
                        instanceId = "${meta.id}#${occurrence - 1}",
                    )
                }

            val absoluteIndex = player.currentMediaItemIndex.coerceIn(0, (tracks.size - 1).coerceAtLeast(0))
            val window = TogetherQueueWindowBuilder.around(tracks, absoluteIndex)
            val nowElapsed = SystemClock.elapsedRealtime()
            val isPlaying = player.playWhenReady && player.playbackState != Player.STATE_ENDED
            val positionMs = player.currentPosition.coerceAtLeast(0L)
            val tracker =
                configCollector.togetherHostRevisionTracker
                    ?: TogetherHostRevisionTracker().also { configCollector.togetherHostRevisionTracker = it }
            val revision =
                tracker.observe(
                    TogetherPlaybackSample(
                        anchorKey = tracks.getOrNull(absoluteIndex)?.queueIdentityKey().orEmpty(),
                        isPlaying = isPlaying,
                        repeatMode = player.repeatMode,
                        shuffleEnabled = player.shuffleModeEnabled,
                        queueSignature = tracks.joinToString("|") { it.queueIdentityKey() },
                        positionMs = positionMs,
                    ),
                    nowElapsed,
                )
            val queueHash = md5(window.tracks.joinToString(separator = "|") { it.queueIdentityKey() })

            TogetherRoomState(
                sessionId = sessionId,
                hostId = hostId,
                settings = TogetherRoomSettings(),
                participants = emptyList(),
                queue = window.tracks,
                queueHash = queueHash,
                currentIndex = window.currentIndex,
                isPlaying = isPlaying,
                positionMs = positionMs,
                repeatMode = player.repeatMode,
                shuffleEnabled = player.shuffleModeEnabled,
                sentAtElapsedRealtimeMs = nowElapsed,
                lastActorId = resolveActionActor(hostId),
                revision = revision,
                sentAtServerMs = sentAtServerMs.coerceAtLeast(0L),
                windowStartIndex = window.windowStartIndex,
            )
        }

    private fun resetPlaybackSpeed(player: Player) {
        if (player.playbackParameters.speed != 1f) {
            player.playbackParameters = PlaybackParameters(1f)
        }
    }

    suspend fun applyRemoteRoomState(
        state: TogetherRoomState,
        force: Boolean = false,
    ) {
        val pid = configCollector.togetherSelfParticipantId ?: return
        val now = SystemClock.elapsedRealtime()

        val pending = delegate.getPendingGuestControl()
        if (force) {
            delegate.clearPendingGuestControl()
        } else if (pending != null) {
            val currentTrackId = state.currentTrack()?.id
            val mismatch =
                (pending.desiredIsPlaying != null && state.isPlaying != pending.desiredIsPlaying) ||
                    (pending.desiredIndex != null && state.currentAbsoluteIndex() != pending.desiredIndex) ||
                    (pending.desiredTrackId != null &&
                        !TogetherTrackIds.matches(currentTrackId, pending.desiredTrackId))
            if (now >= pending.expiresAtElapsedMs) {
                if ((pending.desiredIndex != null || pending.desiredTrackId != null) &&
                    now - pending.requestedAtElapsedMs >= 1200L &&
                    mismatch
                ) {
                    delegate.showTogetherNotice(delegate.getString(R.string.together_song_change_failed), key = "GUEST_SEEK_TIMEOUT")
                }
                delegate.clearPendingGuestControl()
            } else {
                if (mismatch) return
                delegate.clearPendingGuestControl()
            }
        }

        val sentAt = state.sentAtElapsedRealtimeMs
        val lastAppliedSentAt = configCollector.togetherLastAppliedRoomStateSentAtElapsedMs
        val lastRevision = configCollector.togetherLastRevision
        val lastHostId = configCollector.togetherLastHostId
        val stale =
            TogetherPlaybackSync.isStaleState(
                state = state,
                lastRevision = lastRevision,
                lastHostId = lastHostId,
                lastSentAtServerMs = configCollector.togetherLastSentAtServerMs,
                lastSentAtElapsedRealtimeMs = lastAppliedSentAt,
                force = force,
            )
        // NOTE: do not read player state here — this runs on the caller's
        // (often IO) thread and Media3 throws on off-thread player access.
        if (stale) {
            return
        }
        val discontinuity =
            TogetherPlaybackSync.isDiscontinuity(
                state = state,
                lastRevision = lastRevision,
                lastHostId = lastHostId,
                force = force,
            )

        val targetPos =
            TogetherPlaybackSync.targetPositionMs(
                state = state,
                isOnlineSession = configCollector.togetherIsOnlineSession,
                clockSnapshot = configCollector.togetherClock?.snapshot(),
                nowElapsedRealtimeMs = now,
            )

        withContext(Dispatchers.Main) {
            val player = playerProvider()
            configCollector.togetherApplyingRemote = true
            configCollector.togetherSuppressEchoUntilElapsedMs =
                TogetherPlaybackSync.echoSuppressionUntil(
                    SystemClock.elapsedRealtime(),
                )
            try {
                // Map the wire ids onto local media ids once, keep the source
                // metadata for placeholder resolution, and compare the same
                // form against the player below (the host may send bare ids).
                val desiredMetadata = state.queue.map { it.toMediaMetadata() }
                SpotifyPlaceholders.register(desiredMetadata)
                val desiredItems = desiredMetadata.map { it.toMediaItem() }
                val window =
                    TogetherQueueWindow(
                        tracks = state.queue,
                        currentIndex = state.currentIndex.coerceAtLeast(0),
                        windowStartIndex = state.windowStartIndex.coerceAtLeast(0),
                    )
                val windowKeys = window.tracks.map { it.queueIdentityKey() }
                val localKeys = configCollector.togetherLocalQueueKeys
                val localBase = configCollector.togetherLocalQueueBaseIndex
                val localKeysValid =
                    localKeys.isNotEmpty() &&
                        localBase >= 0 &&
                        player.mediaItemCount == localKeys.size
                val mergePlan =
                    if (localKeysValid) {
                        TogetherQueueWindowMerger.plan(
                            localBaseIndex = localBase,
                            localKeys = localKeys,
                            window = window,
                            queueUnchanged = true,
                        )
                    } else {
                        null
                    }

                if (desiredItems.isNotEmpty()) {
                    if (mergePlan == null || mergePlan.rebuild) {
                        val startIndex = window.currentIndex.coerceIn(0, desiredItems.lastIndex)
                        configCollector.togetherLocalQueueBaseIndex = window.windowStartIndex
                        configCollector.togetherLocalQueueKeys = windowKeys
                        configCollector.togetherLastAppliedQueueHash = state.queueHash.ifBlank { "" }
                        delegate.suppressAutoPlayback = false
                        delegate.currentQueue =
                            ListQueue(
                                title = delegate.getString(R.string.music_player),
                                items = desiredItems,
                                startIndex = startIndex,
                                position = targetPos,
                            )
                        delegate.queueTitle = null
                        player.setMediaItems(desiredItems, startIndex, targetPos)
                        player.prepare()
                        if (player.repeatMode != state.repeatMode) player.repeatMode = state.repeatMode
                        if (player.shuffleModeEnabled != state.shuffleEnabled) player.shuffleModeEnabled = state.shuffleEnabled
                        resetPlaybackSpeed(player)
                        player.playWhenReady = state.isPlaying
                        configCollector.togetherLastRemoteAppliedIndex = startIndex
                    } else {
                        // Sliding window: append new upcoming entries and trim
                        // departed history without rebuilding the live queue.
                        if (mergePlan.appended.isNotEmpty()) {
                            val appendedItems = mergePlan.appended.map { it.toMediaMetadata().toMediaItem() }
                            player.addMediaItems(appendedItems)
                        }
                        if (mergePlan.trimFromIndex in 0 until player.mediaItemCount) {
                            player.removeMediaItems(mergePlan.trimFromIndex, player.mediaItemCount)
                        }
                        val keptKeys =
                            if (mergePlan.trimFromIndex >= 0) localKeys.take(mergePlan.trimFromIndex) else localKeys
                        configCollector.togetherLocalQueueKeys = keptKeys + mergePlan.appended.map { it.queueIdentityKey() }

                        val index =
                            if (player.mediaItemCount > 0) {
                                mergePlan.localCurrentIndex.coerceIn(0, player.mediaItemCount - 1)
                            } else {
                                0
                            }
                        val indexChanged = player.mediaItemCount > 0 && index != player.currentMediaItemIndex
                        val playbackStateChanged = player.playWhenReady != state.isPlaying
                        if (player.repeatMode != state.repeatMode) player.repeatMode = state.repeatMode
                        if (player.shuffleModeEnabled != state.shuffleEnabled) player.shuffleModeEnabled = state.shuffleEnabled

                        if (indexChanged) {
                            resetPlaybackSpeed(player)
                            player.seekTo(index, targetPos)
                            player.prepare()
                            player.playWhenReady = state.isPlaying
                        } else {
                            if (playbackStateChanged) {
                                player.playWhenReady = state.isPlaying
                            }
                            if (discontinuity) {
                                // Intent change: hard sync point when the position moved.
                                if (abs(player.currentPosition - targetPos) > TogetherPlaybackSync.SoftDriftStopMs) {
                                    resetPlaybackSpeed(player)
                                    player.seekTo(targetPos)
                                    player.prepare()
                                }
                                if (!state.isPlaying) resetPlaybackSpeed(player)
                            } else if (state.isPlaying && !playbackStateChanged) {
                                // Progress heartbeat: deadband / gentle speed nudge / rare seek.
                                when (
                                    val action =
                                        TogetherPlaybackSync.driftAction(
                                            currentPositionMs = player.currentPosition,
                                            targetPositionMs = targetPos,
                                            isPlaying = state.isPlaying,
                                            canAdjustSpeed = true,
                                            isBuffering = player.playbackState == Player.STATE_BUFFERING,
                                        )
                                ) {
                                    is TogetherDriftAction.Seek -> {
                                        player.seekTo(action.targetPositionMs)
                                        player.prepare()
                                    }

                                    is TogetherDriftAction.AdjustSpeed -> {
                                        if (player.playbackParameters.speed != action.speed) {
                                            player.playbackParameters = PlaybackParameters(action.speed)
                                        }
                                    }

                                    TogetherDriftAction.ResetSpeed -> resetPlaybackSpeed(player)
                                    TogetherDriftAction.None -> Unit
                                }
                            }
                        }
                        configCollector.togetherLastRemoteAppliedIndex = index
                    }
                }
                configCollector.togetherLastRemoteAppliedPlayWhenReady = state.isPlaying
                configCollector.togetherLastAppliedRoomStateSentAtElapsedMs = maxOf(lastAppliedSentAt, sentAt)
                val revision = state.revision
                if (revision > 0L) {
                    if (revision > lastRevision || state.hostId != lastHostId) {
                        configCollector.togetherLastRevision = revision
                        configCollector.togetherLastSentAtServerMs = state.sentAtServerMs
                    } else if (revision == lastRevision) {
                        configCollector.togetherLastSentAtServerMs =
                            maxOf(configCollector.togetherLastSentAtServerMs, state.sentAtServerMs)
                    }
                } else {
                    configCollector.togetherLastRevision = 0L
                    configCollector.togetherLastSentAtServerMs = 0L
                }
                configCollector.togetherLastHostId = state.hostId
                configCollector.togetherSessionState.value =
                    TogetherSessionState.Joined(
                        role = TogetherRole.Guest,
                        sessionId = state.sessionId,
                        selfParticipantId = pid,
                        roomState = state,
                    )
            } finally {
                configCollector.togetherApplyingRemote = false
            }
        }
    }
}
