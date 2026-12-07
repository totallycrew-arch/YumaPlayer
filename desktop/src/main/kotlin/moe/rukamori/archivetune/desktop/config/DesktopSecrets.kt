/*
 * YumaPlayer (2026) | Modified work by MuwMix
 * ArchiveTune (2026) | Original work by © Rukamori
 * GPL-3.0 License | Contributors: see git history
 */

package moe.rukamori.archivetune.desktop.config

/**
 * Runtime resolution of the relay bearer token (YUMA_RULES §6 — never in source).
 *
 * `:desktop:run` injects `TOGETHER_BEARER_TOKEN` from `local.properties` as the
 * `together.bearerToken` system property (see `desktop/build.gradle.kts`); the
 * environment variable is the CI/second-developer fallback. A user-configured
 * token in the properties file still wins over both (TogetherOnlineEndpoint order).
 */
object DesktopSecrets {
    fun defaultBearerToken(): String =
        (
            System.getProperty(PropertyBearerToken)
                ?: System.getenv(EnvBearerToken)
                ?: ""
        ).trim()

    private const val PropertyBearerToken = "together.bearerToken"
    private const val EnvBearerToken = "TOGETHER_BEARER_TOKEN"
}
