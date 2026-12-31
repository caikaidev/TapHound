plugins {
    alias(libs.plugins.android.application)
    alias(libs.plugins.android.library) apply false
    alias(libs.plugins.kotlin.compose)
}

// Keep the library checkout read-only, including its existing build outputs.
project(":glassinput").layout.buildDirectory.set(layout.buildDirectory.dir("library"))
android {
    namespace = "dev.taphound.office"
    compileSdk { version = release(37) { minorApiLevel = 0 } }
    defaultConfig {
        applicationId = "dev.taphound.office"
        minSdk = 26
        targetSdk = 36
        versionCode = 3
        versionName = "1.2"
    }
    sourceSets["main"].apply {
        manifest.srcFile("../AndroidManifest.xml")
        java.srcDir("../src")
        res.srcDir("../res")
    }
    signingConfigs.getByName("debug") {
        storeFile = file("../build/office-debug.jks")
        storePassword = "android"
        keyAlias = "office"
        keyPassword = "android"
    }
    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_11
        targetCompatibility = JavaVersion.VERSION_11
    }
    buildFeatures { compose = true }
}
dependencies {
    implementation(project(":glassinput"))
    implementation(libs.androidx.core.ktx)
    implementation(platform(libs.androidx.compose.bom))
    implementation(libs.androidx.activity.compose)
    implementation(libs.androidx.compose.material.icons.core)
}
