/*
 * YumaPlayer (2026) | Modified work by MuwMix
 * ArchiveTune (2026) | Original work by © Rukamori
 * GPL-3.0 License | Contributors: see git history
 */

package moe.rukamori.archivetune.together

import kotlinx.serialization.Serializable

@Serializable
data class TogetherTrack(
    val id: String,
    val title: String,
    val artists: List<String> = emptyList(),
    val durationSec: Int = -1,
    val thumbnailUrl: String? = null,
    // Protocol v2: stable identity of this queue entry, independent of its
    // position in a sliding window (Spotify queue uid on Spicetify, a synthetic
    // per-entry id on Android). Blank for legacy producers.
    val instanceId: String = "",
)

@Serializable
data class TogetherParticipant(
    val id: String,
    val name: String,
    val isHost: Boolean = false,
    val isPending: Boolean = false,
    val isConnected: Boolean = true,
)

@Serializable
data class TogetherRoomSettings(
    val allowGuestsToAddTracks: Boolean = true,
    val allowGuestsToControlPlayback: Boolean = false,
    val requireHostApprovalToJoin: Boolean = false,
)

@Serializable
data class TogetherRoomState(
    val sessionId: String,
    val hostId: String,
    val participants: List<TogetherParticipant> = emptyList(),
    val settings: TogetherRoomSettings = TogetherRoomSettings(),
    val queue: List<TogetherTrack> = emptyList(),
    val queueHash: String = "",
    val currentIndex: Int = 0,
    val isPlaying: Boolean = false,
    val positionMs: Long = 0L,
    val repeatMode: Int = 0,
    val shuffleEnabled: Boolean = false,
    val sentAtElapsedRealtimeMs: Long = 0L,
    // Participant id who triggered the latest playback change (blank = host).
    // Lets the activity log name a guest who used control permissions instead
    // of always attributing changes to the host. Unknown to older clients.
    val lastActorId: String = "",
    // Protocol v2: increments only when the host's playback intent changes
    // (play/pause, seek, track change, queue/repeat/shuffle). Periodic progress
    // snapshots keep the same revision so guests can tell an actual jump from
    // ordinary network delay.
    val revision: Long = 0L,
    // Protocol v2: host's estimate of the relay server's monotonic clock when
    // this state was sampled. Zero while the host has not synced its clock yet.
    val sentAtServerMs: Long = 0L,
    // Protocol v2: absolute queue index of queue[0] on the host. `queue` is a
    // bounded window (up to 15 previous, current, up to 15 upcoming) and
    // `currentIndex` is relative to that window.
    val windowStartIndex: Int = 0,
)

sealed class TogetherRole {
    data object Host : TogetherRole()

    data object Guest : TogetherRole()
}

sealed class TogetherSessionState {
    data object Idle : TogetherSessionState()

    data class Hosting(
        val sessionId: String,
        val joinLink: String,
        val localAddressHint: String?,
        val port: Int,
        val settings: TogetherRoomSettings,
        val roomState: TogetherRoomState?,
    ) : TogetherSessionState()

    data class HostingOnline(
        val sessionId: String,
        val code: String,
        val settings: TogetherRoomSettings,
        val roomState: TogetherRoomState?,
    ) : TogetherSessionState()

    data class Joining(
        val joinLink: String,
    ) : TogetherSessionState()

    data class JoiningOnline(
        val code: String,
    ) : TogetherSessionState()

    data class Joined(
        val role: TogetherRole,
        val sessionId: String,
        val selfParticipantId: String,
        val roomState: TogetherRoomState,
    ) : TogetherSessionState()

    data class Error(
        val message: String,
        val recoverable: Boolean = true,
    ) : TogetherSessionState()
}

val TogetherSessionState.isConnectedToSession: Boolean
    get() =
        when (this) {
            is TogetherSessionState.Hosting -> roomState != null

            is TogetherSessionState.HostingOnline -> roomState != null

            is TogetherSessionState.Joined -> true

            TogetherSessionState.Idle,
            is TogetherSessionState.Joining,
            is TogetherSessionState.JoiningOnline,
            is TogetherSessionState.Error,
            -> false
        }
