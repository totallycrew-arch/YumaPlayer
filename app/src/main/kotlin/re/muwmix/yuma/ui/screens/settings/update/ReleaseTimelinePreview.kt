/*
 * YumaPlayer (2026) | Modified work by MuwMix
 * ArchiveTune (2026) | Original work by © Rukamori
 * GPL-3.0 License | Contributors: see git history
 */

package re.muwmix.yuma.ui.screens.settings

import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.runtime.Composable
import androidx.compose.ui.Modifier
import re.muwmix.yuma.ui.settings.SettingsDimensions
import re.muwmix.yuma.ui.theme.TestThemeWrapper
import re.muwmix.yuma.ui.theme.ThemePreviews
import re.muwmix.yuma.utils.ReleaseNotes
import re.muwmix.yuma.utils.ReleaseNotesParser
import re.muwmix.yuma.utils.ReleaseNotesSummary

@ThemePreviews
@Composable
private fun ReleaseTimelinePreview() {
    val parsed = ReleaseNotesParser.parse(PreviewNotes) as? ReleaseNotes.Parsed
    val summary = parsed?.summary ?: ReleaseNotesSummary()
    val sections =
        parsed?.sections.orEmpty().map { section ->
            ReleaseTimelineSectionState(
                id = section.id,
                title = section.title,
                category = section.category,
                items = section.items,
            )
        }
    TestThemeWrapper {
        ReleaseTimeline(
            state =
                ReleaseTimelineState(
                    entries =
                        listOf(
                            ReleaseTimelineEntry(
                                releaseKey = "v1.2.0",
                                version = "1.2.0",
                                name = "Timeline release",
                                publishedAt = "2026-10-21T12:00:00Z",
                                isLatest = true,
                                isInstalled = true,
                                isPrerelease = false,
                                imageUrl = null,
                                htmlUrl = "https://github.com/totallycrew-arch/YumaPlayer/releases",
                                sections = sections,
                                summary = summary,
                                fallbackMarkdown = null,
                            ),
                            ReleaseTimelineEntry(
                                releaseKey = "v1.1.0",
                                version = "1.1.0",
                                name = null,
                                publishedAt = "2026-09-14T12:00:00Z",
                                isLatest = false,
                                isInstalled = false,
                                isPrerelease = false,
                                imageUrl = null,
                                htmlUrl = "https://github.com/totallycrew-arch/YumaPlayer/releases",
                                sections = sections,
                                summary = summary,
                                fallbackMarkdown = null,
                            ),
                        ),
                ),
            actions = ReleaseTimelineActions(onOpenRelease = {}),
            listState = rememberLazyListState(),
            bottomPadding = SettingsDimensions.ScreenBottomPadding,
            modifier = Modifier.padding(horizontal = SettingsDimensions.ScreenHorizontalPadding),
        )
    }
}

private const val PreviewNotes =
    """
    # Changelog

    ## Features

    - Add a release timeline with independent sections — by @alex
    - Show readable badges for latest and installed releases — by @sam

    ## Fixes

    - Keep dates aligned with published release timestamps — by @kim

    ## Performance

    - Render long categories in compact previews — by @lee
    """
