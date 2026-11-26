import type { ExpoConfig } from "expo/config"
import { versionCode } from "./plugins/androidRelease.js"

const VARIANTS = {
  staging: {
    bundleIdentifier: "money.zk.mobile.staging",
    passkeyDomain: "staging.zk.money",
  },
  store: {
    bundleIdentifier: "money.zk.mobile",
    passkeyDomain: "auth.zk.money",
  },
}

const variant = process.env.APP_VARIANT || "staging"
if (!Object.hasOwn(VARIANTS, variant)) {
  throw new Error(`APP_VARIANT is "${variant}"; set it to ${Object.keys(VARIANTS).join(" or ")}`)
}
const { bundleIdentifier, passkeyDomain } = VARIANTS[variant as keyof typeof VARIANTS]
const now = new Date()

const config: ExpoConfig = {
  name: "zk.money",
  slug: "zkmoney",
  owner: "zkmoney",
  extra: { eas: { projectId: "694e3dd1-0183-49b7-8383-65dd942ec4a3" } },
  version: "0.0.1",
  orientation: "portrait",
  icon: "./assets/icon.png",
  userInterfaceStyle: "automatic",
  platforms: ["ios", "android"],
  ios: {
    supportsTablet: false,
    bundleIdentifier,
    buildNumber: now.toISOString().slice(0, 16).replace(/\D/g, ""),
    appleTeamId: "YL5MS3Z639",
    associatedDomains: [`webcredentials:${passkeyDomain}`],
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
    icon: {
      light: "./assets/icon.png",
      dark: "./assets/icon-dark.png",
      tinted: "./assets/icon-tinted.png",
    },
  },
  android: {
    package: bundleIdentifier,
    versionCode: versionCode(now),
    allowBackup: false,
    adaptiveIcon: {
      foregroundImage: "./assets/adaptive-icon-foreground.png",
      backgroundImage: "./assets/adaptive-icon-background.png",
      monochromeImage: "./assets/adaptive-icon-monochrome.png",
    },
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
    [
      "expo-camera",
      {
        cameraPermission:
          "zk.money uses the camera to scan QR codes, such as a pay code. It doesn't keep any picture.",
        microphonePermission: false,
        recordAudioAndroid: false,
      },
    ],
    "./plugins/withLaunchScreen",
    "./plugins/withAndroidRelease",
    "./plugins/withAndroidLargeScreens",
  ],
}

export default config
