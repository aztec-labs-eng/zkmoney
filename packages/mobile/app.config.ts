import { copyFileSync } from "node:fs"
import { join } from "node:path"
import type { ExpoConfig } from "expo/config"
import { type ConfigPlugin, withDangerousMod } from "expo/config-plugins"

const withLaunchScreen: ConfigPlugin = (config) =>
  withDangerousMod(config, [
    "ios",
    async (config) => {
      const { projectRoot, platformProjectRoot, projectName = "" } = config.modRequest
      copyFileSync(
        join(projectRoot, "assets/LaunchScreen.storyboard"),
        join(platformProjectRoot, projectName, "SplashScreen.storyboard"),
      )
      return config
    },
  ])

const config: ExpoConfig = {
  name: "zk.money",
  slug: "zkmoney",
  version: "1.0.0",
  orientation: "portrait",
  icon: "./assets/icon.png",
  userInterfaceStyle: "dark",
  platforms: ["ios", "android"],
  ios: {
    supportsTablet: false,
    bundleIdentifier: "money.zk.mobile-proto",
    buildNumber: new Date().toISOString().slice(0, 16).replace(/\D/g, ""),
    appleTeamId: "YL5MS3Z639",
    associatedDomains: ["webcredentials:staging.zk.money"],
    config: { usesNonExemptEncryption: false },
    infoPlist: { CFBundleURLTypes: [] },
    privacyManifests: {
      NSPrivacyTracking: false,
      NSPrivacyTrackingDomains: [],
      NSPrivacyCollectedDataTypes: [],
      NSPrivacyAccessedAPITypes: [
        {
          NSPrivacyAccessedAPIType: "NSPrivacyAccessedAPICategoryDiskSpace",
          NSPrivacyAccessedAPITypeReasons: ["E174.1"],
        },
      ],
    },
  },
  android: {
    package: "money.zk.mobile",
    allowBackup: false,
  },
  plugins: [
    [
      "expo-build-properties",
      { ios: { deploymentTarget: "18.4" }, android: { minSdkVersion: 28 } },
    ],
    [
      "expo-font",
      {
        fonts: [
          "../design/core/fonts/Sen-Regular.ttf",
          "../design/core/fonts/Sen-Medium.ttf",
          "../design/core/fonts/Sen-SemiBold.ttf",
          "../design/core/fonts/Sen-Bold.ttf",
        ],
      },
    ],
  ],
}

export default withLaunchScreen(config)
