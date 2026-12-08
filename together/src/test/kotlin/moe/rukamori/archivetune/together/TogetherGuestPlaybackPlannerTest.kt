/*
 * YumaPlayer (2026) | GPL-3.0 License | Contributors: see git history
 */
package moe.rukamori.archivetune.together

import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

class TogetherGuestPlaybackPlannerTest {

    private val bareId = "3n3Ppam7vgaVa1iaRUc9LZ"
    private val youTubeId = "dQw4w9WgXcQ"

    private fun room(
        queue: List<TogetherTrack>,
        allowControl: Boolean = true,
        allowAdd: Boolean = true,
    ): TogetherRoomState =
        TogetherRoomState(
            sessionId = "sess",
            hostId = "host",
            settings =
                TogetherRoomSettings(
                    allowGuestsToAddTracks = allowAdd,
                    allowGuestsToControlPlayback = allowControl,
                ),
            queue = queue,
        )

    private fun track(id: String): TogetherTrack =
        TogetherTrack(id = id, title = "Loverboy", artists = listOf("A-Wall"), durationSec = 224)

    @Test
    fun aTrackQueuedUnderTheHostsBareId_isASeekNotADuplicateAdd() {
        // A Spicetify host lists `3n3…`; the Android guest's local media id is
        // its placeholder form `spotify:3n3…`. The planner must see one track.
        val ops =
            TogetherGuestPlaybackPlanner.planPlayTrackNow(
                roomState = room(listOf(track(bareId))),
                track = track("spotify:$bareId"),
                positionMs = 42_000L,
                playWhenReady = false,
            )

        assertEquals(
            listOf<TogetherGuestOp>(
                TogetherGuestOp.Control(
                    ControlAction.SeekToTrack(trackId = "spotify:$bareId", positionMs = 42_000L),
                ),
            ),
            ops,
        )
    }

    @Test
    fun anAbsentTrackBecomesAPlayNextAddFollowedByASeek() {
        val ops =
            TogetherGuestPlaybackPlanner.planPlayTrackNow(
                roomState = room(listOf(track(youTubeId))),
                track = track("spotify:$bareId"),
                positionMs = 0L,
                playWhenReady = true,
            )

        assertEquals(
            listOf<TogetherGuestOp>(
                TogetherGuestOp.AddTrack(
                    track = track("spotify:$bareId"),
                    mode = AddTrackMode.PLAY_NEXT,
                ),
                TogetherGuestOp.Control(ControlAction.SeekToTrack(trackId = "spotify:$bareId", positionMs = 0L)),
                TogetherGuestOp.Control(ControlAction.Play),
            ),
            ops,
        )
    }

    @Test
    fun youtubeTracksKeepMatchingByName() {
        val ops =
            TogetherGuestPlaybackPlanner.planPlayTrackNow(
                roomState = room(listOf(track(youTubeId))),
                track = track(youTubeId),
                positionMs = 0L,
                playWhenReady = false,
            )

        assertTrue(ops.size == 1)
        assertEquals(
            TogetherGuestOp.Control(ControlAction.SeekToTrack(trackId = youTubeId, positionMs = 0L)),
            ops.single(),
        )
    }

    @Test
    fun controlDisabledProducesNoOps() {
        val ops =
            TogetherGuestPlaybackPlanner.planPlayTrackNow(
                roomState = room(listOf(track(bareId)), allowControl = false),
                track = track("spotify:$bareId"),
                positionMs = 0L,
                playWhenReady = true,
            )

        assertTrue(ops.isEmpty())
    }
}
