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

const VARIANTS = {
  staging: {
    displayName: "zk staging",
    bundleIdentifier: "money.zk.mobile.staging",
    passkeyDomain: "staging.zk.money",
    linkDomains: ["staging.zk.money", "wallet.staging.zk.money"],
  },
  store: {
    displayName: "zk.money",
    bundleIdentifier: "money.zk.mobile",
    passkeyDomain: "auth.zk.money",
    linkDomains: ["zk.money", "wallet.zk.money"],
  },
}

const variant = process.env.APP_VARIANT || "staging"
if (!Object.hasOwn(VARIANTS, variant)) {
  throw new Error(`APP_VARIANT is "${variant}"; set it to ${Object.keys(VARIANTS).join(" or ")}`)
}
const { displayName, bundleIdentifier, passkeyDomain, linkDomains } =
  VARIANTS[variant as keyof typeof VARIANTS]

// The pages each host opens the app on, as its apple-app-site-association and Digital Asset Links
// name them (iac): the apex's short links, then the wallet's link pages, each with `/pay/<tag>`.
// Every other page, `/claim` included, stays in the browser.
const [apex, walletHost] = linkDomains
const LINK_PAGES: [string, string[]][] = [
  [apex, ["/p", "/r", "/connect"]],
  [walletHost, ["/link", "/p", "/request", "/r", "/connect"]],
]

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
    config: { usesNonExemptEncryption: true },
    infoPlist: { CFBundleDisplayName: displayName, CFBundleURLTypes: [] },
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
    // One filter per host: Android joins every `<data>` in a filter, so one filter for both
    // would also open the wallet's pages on the apex.
    intentFilters: LINK_PAGES.map(([host, pages]) => ({
      action: "VIEW",
      autoVerify: true,
      category: ["BROWSABLE", "DEFAULT"],
      data: [
        ...pages.map((path) => ({ scheme: "https", host, path })),
        { scheme: "https", host, pathPattern: "/pay/..*" },
      ],
    })),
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
