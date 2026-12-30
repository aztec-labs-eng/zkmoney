plugins {
    id("com.android.application")
    id("org.jetbrains.kotlin.android")
    id("org.jetbrains.kotlin.plugin.compose")
}

fun git(vararg arguments: String) =
    providers.exec { commandLine("git", *arguments); workingDir = rootDir }.standardOutput.asText.get().trim()

// The commit the build is from, on the app's screen and in its version
val commit = git("rev-parse", "--short=10", "HEAD") + if (git("status", "--porcelain", ".").isEmpty()) "" else "-changed"

android {
    namespace = "money.zk.passportcheck"
    compileSdk = 36
    ndkVersion = "27.1.12297006"

    defaultConfig {
        applicationId = "money.zk.passportcheck"
        // The log hook in quiet.cpp needs Android 11
        minSdk = 30
        targetSdk = 36
        versionCode = 1
        versionName = "1.0 ($commit)"
        ndk { abiFilters += "arm64-v8a" }
        externalNativeBuild { cmake { arguments += "-DANDROID_SUPPORT_FLEXIBLE_PAGE_SIZES=ON" } }
        buildConfigField("boolean", "LOUD", "false")
        buildConfigField("boolean", "SHOW_SCREENS", "false")
    }

    flavorDimensions += "passport"
    productFlavors {
        create("real") { dimension = "passport" }
        create("rehearsal") {
            dimension = "passport"
            applicationIdSuffix = ".rehearsal"
            buildConfigField("boolean", "LOUD", project.hasProperty("loud").toString())
            buildConfigField("boolean", "SHOW_SCREENS", project.hasProperty("showScreens").toString())
        }
    }

    buildTypes {
        release {
            isMinifyEnabled = true
            proguardFiles(getDefaultProguardFile("proguard-android-optimize.txt"), "rules.pro")
            signingConfig = signingConfigs.getByName("debug")
        }
    }

    externalNativeBuild { cmake { path = file("src/main/cpp/CMakeLists.txt") } }
    buildFeatures {
        compose = true
        buildConfig = true
    }
    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }
}

kotlin {
    compilerOptions { jvmTarget = org.jetbrains.kotlin.gradle.dsl.JvmTarget.JVM_17 }
}

dependencies {
    implementation("com.github.zkpassport.zkpassport-packages:zkpassport-sdk:mobile-sdk-v0.1.5")
    // The SDK's own prover, to verify the proofs it made
    implementation("com.github.madztheo:noir_android:1.0.0-1")
    implementation("org.jetbrains.kotlinx:kotlinx-coroutines-android:1.10.2")
    implementation(platform("androidx.compose:compose-bom:2025.05.00"))
    implementation("androidx.compose.material3:material3")
    implementation("androidx.activity:activity-compose:1.10.1")
}
