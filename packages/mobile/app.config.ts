import type { ExpoConfig } from "expo/config"

const VARIANTS = {
  staging: {
    bundleIdentifier: "money.zk.mobile.staging",
    passkeyDomain: "staging.zk.money",
    linkDomains: ["staging.zk.money", "wallet.staging.zk.money"],
  },
  store: {
    bundleIdentifier: "money.zk.mobile",
    passkeyDomain: "auth.zk.money",
    linkDomains: ["zk.money", "wallet.zk.money"],
  },
}

const variant = process.env.APP_VARIANT || "staging"
if (!Object.hasOwn(VARIANTS, variant)) {
  throw new Error(`APP_VARIANT is "${variant}"; set it to ${Object.keys(VARIANTS).join(" or ")}`)
}
const { bundleIdentifier, passkeyDomain, linkDomains } = VARIANTS[variant as keyof typeof VARIANTS]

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
    bundleIdentifier,
    buildNumber: new Date().toISOString().slice(0, 16).replace(/\D/g, ""),
    appleTeamId: "YL5MS3Z639",
    associatedDomains: [
      `webcredentials:${passkeyDomain}`,
      ...linkDomains.map((domain) => `applinks:${domain}`),
    ],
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
    package: bundleIdentifier,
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
    "./plugins/withLaunchScreen",
  ],
}

export default config
