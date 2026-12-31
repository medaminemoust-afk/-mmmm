plugins {
    id("com.android.application")
}

android {
    namespace = "com.vibe.app"
    compileSdk = 34

    defaultConfig {
        applicationId = "com.vibe.app"
        minSdk = 24
        targetSdk = 34
        versionCode = 25
        versionName = "1.8.9"
    }

    // A key that lives with the project. Debug builds signed with the machine's own debug
    // keystore cannot install over an APK built somewhere else, so every vibe build is signed
    // with this one and updates always install on top of the previous version.
    signingConfigs {
        create("vibe") {
            // Absolute on purpose: relative paths resolve against the module dir differently
            // depending on how Gradle is invoked.
            storeFile = File(rootProject.rootDir.parentFile, "vibe-release.jks")
            storePassword = "vibeoffline"
            keyAlias = "vibe"
            keyPassword = "vibeoffline"
        }
    }

    buildTypes {
        getByName("debug") {
            signingConfig = signingConfigs.getByName("vibe")
        }
        release {
            isMinifyEnabled = false
            signingConfig = signingConfigs.getByName("vibe")
        }
    }

    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }
}

dependencies {
    implementation("androidx.webkit:webkit:1.11.0")
    implementation("androidx.core:core:1.13.1")
}
