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
const { bundleIdentifier, passkeyDomain } = VARIANTS[variant as keyof typeof VARIANTS]

// App Clip spike (capy/app-clip-spike, AZT-276): CLIP adds one App Clip target to ios/ at prebuild.
// "rn" is targets/clip, React Native with the app's pods; "native" is targets/clipnative, SwiftUI
// with the wallet-engine sources and no React Native. Unset adds none.
const CLIPS = { rn: "clip", native: "clipnative" }
const clip = process.env.CLIP
if (clip !== undefined && !Object.hasOwn(CLIPS, clip)) {
  throw new Error(`CLIP is "${clip}"; set it to ${Object.keys(CLIPS).join(" or ")}, or unset it`)
}
const clipPlugins: NonNullable<ExpoConfig["plugins"]> =
  clip === undefined
    ? []
    : [
        ["@bacons/apple-targets", { match: CLIPS[clip as keyof typeof CLIPS] }],
        ...(clip === "rn" ? ["./plugins/withAppClipPods"] : []),
      ]

const config: ExpoConfig = {
  name: "zk.money",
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
    ...clipPlugins,
  ],
}

export default config
