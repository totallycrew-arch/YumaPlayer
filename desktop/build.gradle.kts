import java.util.Properties
import org.jetbrains.compose.compose

plugins {
    alias(libs.plugins.kotlin.jvm)
    alias(libs.plugins.kotlin.serialization)
    alias(libs.plugins.compose.multiplatform)
    alias(libs.plugins.compose.compiler)
    application
}

kotlin {
    jvmToolchain(21)
}

application {
    mainClass.set("moe.rukamori.archivetune.desktop.MainKt")
}

// YUMA_RULES §6: the relay token lives in local.properties (or the environment), never in
// source. Gradle injects it into the run JVM as a system property; DesktopSecrets resolves
// system property first, then the TOGETHER_BEARER_TOKEN environment variable.
val localProperties =
    Properties().apply {
        val file = rootProject.file("local.properties")
        if (file.exists()) file.inputStream().use { load(it) }
    }

tasks.named<JavaExec>("run") {
    localProperties
        .getProperty("TOGETHER_BEARER_TOKEN")
        ?.trim()
        ?.takeIf { it.isNotEmpty() }
        ?.let { token -> systemProperty("together.bearerToken", token) }
}

dependencies {
    // Direct coordinates via compose("..."): the compose.foundation/material3/desktop.currentOs
    // accessors are deprecated in CMP 1.13 (versions injected by the plugin).
    implementation(compose("org.jetbrains.compose.ui:ui"))
    implementation(compose("org.jetbrains.compose.foundation:foundation"))
    implementation(compose("org.jetbrains.compose.material3:material3"))
    implementation(project(":together"))
    implementation(libs.kotlinx.serialization.json)
    implementation(libs.koin.core)
    implementation(libs.koin.compose)

    testImplementation(libs.junit)
    testImplementation(libs.kotlinx.coroutines.test)
}
