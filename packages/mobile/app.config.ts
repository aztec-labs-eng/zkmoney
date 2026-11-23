import type { ExpoConfig } from "expo/config"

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
const { passkeyDomain, ...ids } = VARIANTS[variant as keyof typeof VARIANTS]
// The smoke test signs with a wildcard team profile, so it takes no passkey domain.
const smoke = process.env.EXPO_PUBLIC_RN_SMOKE === "true"
const bundleIdentifier = smoke ? "money.zk.mobile.rnsmoke" : ids.bundleIdentifier

const config: ExpoConfig = {
  name: smoke ? "RN smoke" : "zk.money",
  slug: "zkmoney",
  version: "0.0.1",
  orientation: "portrait",
  icon: "./assets/icon.png",
  userInterfaceStyle: "automatic",
  platforms: ["ios", "android"],
  ios: {
    supportsTablet: false,
    bundleIdentifier,
    buildNumber: new Date().toISOString().slice(0, 16).replace(/\D/g, ""),
    appleTeamId: "YL5MS3Z639",
    associatedDomains: smoke ? undefined : [`webcredentials:${passkeyDomain}`],
    config: { usesNonExemptEncryption: false },
    infoPlist: {
      CFBundleURLTypes: [],
      // ponytail: smoke test reaches a local network over plain HTTP on the LAN.
      NSAppTransportSecurity: { NSAllowsArbitraryLoads: true },
      NSLocalNetworkUsageDescription: "The smoke test reaches a local Aztec network.",
    },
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
    "./plugins/withReleaseSigning",
  ],
}

export default config
