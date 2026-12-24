/*
 * YumaPlayer (2026) | Modified work by MuwMix
 * ArchiveTune (2026) | Original work by © Rukamori
 * GPL-3.0 License | Contributors: see git history
 */

package re.muwmix.yuma.playback.listeners

import android.net.Uri
import android.os.Bundle
import android.os.SystemClock
import androidx.datastore.core.DataStore
import androidx.datastore.preferences.core.Preferences
import androidx.media3.common.MediaItem
import androidx.media3.common.Player
import androidx.media3.common.Timeline
import androidx.media3.exoplayer.ExoPlayer
import io.mockk.Runs
import io.mockk.coVerify
import io.mockk.every
import io.mockk.just
import io.mockk.mockk
import io.mockk.mockkConstructor
import io.mockk.mockkStatic
import io.mockk.unmockkAll
import io.mockk.verify
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.test.advanceUntilIdle
import kotlinx.coroutines.test.runTest
import moe.rukamori.archivetune.together.TogetherRole
import moe.rukamori.archivetune.together.TogetherRoomSettings
import moe.rukamori.archivetune.together.TogetherRoomState
import moe.rukamori.archivetune.together.TogetherSessionState
import org.junit.After
import org.junit.Before
import org.junit.Test
import re.muwmix.yuma.extensions.toMediaItem
import re.muwmix.yuma.models.MediaMetadata
import re.muwmix.yuma.playback.queues.Queue

@OptIn(ExperimentalCoroutinesApi::class)
class TogetherGuestEchoRegressionTest {

    private lateinit var player: Player
    private lateinit var playerDelegate: MusicServicePlayerListeners.PlayerDelegate
    private lateinit var queueDelegate: MusicServicePlayerListeners.QueueDelegate
    private lateinit var historyDelegate: MusicServicePlayerListeners.HistoryDelegate
    private lateinit var widgetDelegate: MusicServicePlayerListeners.WidgetDelegate
    private lateinit var metadataDelegate: MusicServicePlayerListeners.MetadataDelegate
    private lateinit var notificationDelegate: MusicServicePlayerListeners.NotificationDelegate
    private lateinit var crossfadeHooks: MusicServicePlayerListeners.CrossfadeHooks
    private lateinit var sessionState: MutableStateFlow<TogetherSessionState>
    private lateinit var itemA: MediaItem
    private lateinit var itemB: MediaItem

    @Before
    fun setup() {
        mockkStatic(Uri::class)
        every { Uri.parse(any()) } answers {
            val value = firstArg<String>()
            mockk<Uri>(relaxed = true).also { uri ->
                every { uri.toString() } returns value
            }
        }
        mockkConstructor(Bundle::class)
        every { anyConstructed<Bundle>().putBoolean(any(), any()) } returns Unit
        every { anyConstructed<Bundle>().getBoolean(any(), any()) } returns false
        mockkStatic(SystemClock::class)
        every { SystemClock.elapsedRealtime() } returns 10_000L

        itemA = metadata("a").toMediaItem()
        itemB = metadata("b").toMediaItem()

        val timeline = mockk<Timeline>(relaxed = true)
        every { timeline.isEmpty } returns true
        player = mockk(relaxed = true)
        every { player.currentMediaItemIndex } returns 1
        every { player.mediaItemCount } returns 2
        every { player.getMediaItemAt(0) } returns itemA
        every { player.getMediaItemAt(1) } returns itemB
        every { player.currentMediaItem } returns itemB
        every { player.currentTimeline } returns timeline
        every { player.currentPosition } returns 0L
        every { player.repeatMode } returns Player.REPEAT_MODE_OFF
        every { player.shuffleModeEnabled } returns false
        every { player.playbackState } returns Player.STATE_READY

        playerDelegate =
            mockk<MusicServicePlayerListeners.PlayerDelegate>(relaxed = true).also { delegate ->
                every { delegate.player } returns player
                every { delegate.localPlayer } returns mockk<ExoPlayer>(relaxed = true)
            }
        val queue = mockk<Queue>(relaxed = true)
        every { queue.isContextQueue } returns false
        every { queue.hasNextPage() } returns false
        every { queue.hasPendingContextItems } returns false
        sessionState = MutableStateFlow(TogetherSessionState.Idle)
        queueDelegate =
            mockk<MusicServicePlayerListeners.QueueDelegate>(relaxed = true).also { delegate ->
                every { delegate.currentQueue } returns queue
                every { delegate.suppressAutoPlayback } returns false
                every { delegate.isInitializingQueue } returns false
                every { delegate.dataStore } returns mockk<DataStore<Preferences>>(relaxed = true)
                every { delegate.isDisliked(any<String>()) } returns false
                every { delegate.isDisliked(any<MediaItem>()) } returns false
                every { delegate.isArtistMarkedAsAi(any<MediaItem>()) } returns false
                every { delegate.togetherSessionState } returns sessionState
                every { delegate.isTogetherApplyingRemote() } returns false
                every { delegate.togetherSuppressEchoUntilElapsedMs } returns 0L
                every { delegate.togetherLastRemoteAppliedIndex } returns -1
                every { delegate.togetherLastRemoteAppliedPlayWhenReady } returns null
                every { delegate.requestTogetherControl(any()) } just Runs
                every { delegate.onInfiniteQueueEnabled() } just Runs
                every { delegate.setPreviousQueueLoading(any()) } just Runs
            }
        historyDelegate = mockk(relaxed = true)
        widgetDelegate = mockk(relaxed = true)
        metadataDelegate = mockk(relaxed = true)
        notificationDelegate = mockk(relaxed = true)
        crossfadeHooks =
            mockk<MusicServicePlayerListeners.CrossfadeHooks>(relaxed = true).also { hooks ->
                every { hooks.isCrossfading } returns false
                every { hooks.crossfadeHandoffInProgress } returns false
                every { hooks.isCrossmixTransitioning } returns false
                every { hooks.currentEffectivePlayerVolume() } returns 0f
                every { hooks.crossmixProcessorFor(any()) } returns null
            }
    }

    @After
    fun tearDown() {
        unmockkAll()
    }

    @Test
    fun remoteAppliedSeekEchoDoesNotRevertToPreviousRoomState() = runTest {
        val oldState = roomState(currentIndex = 0, revision = 1)
        sessionState.value = joined(oldState)
        every { queueDelegate.isTogetherApplyingRemote() } returns true

        val handler = handler(this)
        handler.onMediaItemTransition(itemB, Player.MEDIA_ITEM_TRANSITION_REASON_SEEK)
        advanceUntilIdle()

        coVerify(exactly = 0) { queueDelegate.applyRemoteRoomState(any(), any()) }
        verify(exactly = 0) { queueDelegate.requestTogetherControl(any()) }
    }

    @Test
    fun guestSeekWithControlDisabledRevertsToLatestRoomStateNotStaleCapture() = runTest {
        val oldState = roomState(currentIndex = 0, revision = 1)
        val latestState = roomState(currentIndex = 1, revision = 2)
        sessionState.value = joined(oldState)

        val handler = handler(this)
        handler.onMediaItemTransition(itemB, Player.MEDIA_ITEM_TRANSITION_REASON_SEEK)
        // A newer broadcast lands before the revert coroutine runs.
        sessionState.value = joined(latestState)
        advanceUntilIdle()

        coVerify(exactly = 1) { queueDelegate.applyRemoteRoomState(latestState, force = true) }
        coVerify(exactly = 0) { queueDelegate.applyRemoteRoomState(oldState, any()) }
        verify(exactly = 0) { queueDelegate.requestTogetherControl(any()) }
    }

    private fun handler(scope: CoroutineScope): PlayerTransitionHandler =
        PlayerTransitionHandler(
            scope = scope,
            playerDelegate = playerDelegate,
            queueDelegate = queueDelegate,
            historyDelegate = historyDelegate,
            widgetDelegate = widgetDelegate,
            metadataDelegate = metadataDelegate,
            notificationDelegate = notificationDelegate,
            togetherPlaybackEchoPolicy = TogetherPlaybackEchoPolicy,
            crossfadeHooks = crossfadeHooks,
        )

    private fun roomState(
        currentIndex: Int,
        revision: Long,
    ): TogetherRoomState =
        TogetherRoomState(
            sessionId = "s",
            hostId = "host",
            settings = TogetherRoomSettings(allowGuestsToControlPlayback = false),
            queue = listOf(track("a"), track("b")),
            currentIndex = currentIndex,
            revision = revision,
        )

    private fun joined(state: TogetherRoomState): TogetherSessionState.Joined =
        TogetherSessionState.Joined(
            role = TogetherRole.Guest,
            sessionId = state.sessionId,
            selfParticipantId = "guest",
            roomState = state,
        )

    private fun track(id: String) =
        moe.rukamori.archivetune.together.TogetherTrack(
            id = id,
            title = "Track $id",
            artists = listOf("Artist"),
            durationSec = 180,
        )

    private companion object {
        fun metadata(id: String): MediaMetadata =
            MediaMetadata(
                id = id,
                title = "Track $id",
                artists = emptyList(),
                duration = 180,
            )
    }
}
