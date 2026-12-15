// The wallet's AGP and SDK levels (react-native's libs.versions.toml). AGP 9 compiles Kotlin itself.
plugins {
  id("com.android.application") version "9.2.1"
}

android {
  namespace = "money.zk.screenoff"
  compileSdk = 37

  defaultConfig {
    applicationId = "money.zk.screenoff"
    // Android 14 is the first with a short service.
    minSdk = 34
    targetSdk = 36
    versionCode = 1
    versionName = "1"
  }
}
