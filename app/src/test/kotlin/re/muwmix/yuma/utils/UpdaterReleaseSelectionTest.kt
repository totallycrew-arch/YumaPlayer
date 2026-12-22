/*
 * YumaPlayer (2026) | Original work by MuwMix / GPL-3.0 License
 */

package re.muwmix.yuma.utils

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class UpdaterReleaseSelectionTest {

    private fun release(
        version: String,
        publishedAt: String,
        prerelease: Boolean = false,
    ): ReleaseInfo =
        ReleaseInfo(
            tagName = "v$version",
            name = "YumaPlayer $version",
            body = null,
            publishedAt = publishedAt,
            htmlUrl = "https://github.com/totallycrew-arch/YumaPlayer/releases/tag/v$version",
            prerelease = prerelease,
        )

    @Test
    fun `newest publication wins inside one RC family even with a smaller numeric counter`() {
        val older = release("1.2.0-RC.4.21", "2026-12-10T16:53:42Z")
        val newer = release("1.2.0-RC.4.4", "2026-12-22T10:00:00Z")
        assertEquals("v1.2.0-RC.4.4", Updater.findLatestRelease(listOf(older, newer))?.tagName)
    }

    @Test
    fun `older RC is never offered as a downgrade`() {
        assertFalse(Updater.isUpdateAvailable("v1.2.0-RC.4.3", "1.2.0-RC.4.4"))
        assertTrue(Updater.isUpdateAvailable("v1.2.0-RC.4.4", "1.2.0-RC.4.3"))
    }

    @Test
    fun `a stable release still outranks any RC family`() {
        val stable = release("1.2.0", "2026-12-01T00:00:00Z")
        val rc = release("1.2.0-RC.4.21", "2026-12-10T00:00:00Z")
        assertEquals("v1.2.0", Updater.findLatestRelease(listOf(stable, rc))?.tagName)
    }

    @Test
    fun `different RC families keep semver precedence`() {
        val olderFamily = release("1.2.0-RC.4.21", "2026-12-22T10:00:00Z")
        val newerFamily = release("1.2.0-RC.5.1", "2026-12-10T00:00:00Z")
        assertEquals("v1.2.0-RC.5.1", Updater.findLatestRelease(listOf(olderFamily, newerFamily))?.tagName)
    }
}
