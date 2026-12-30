import type { ExpoConfig } from "expo/config"
import { versionCode } from "./plugins/androidRelease.js"

/**
 * Each build of the app. `icons` are its app icons (scripts/brand-assets.mjs), so the two builds
 * look different on one phone. `uploadCertificate` is the SHA-256 of the key that signs the
 * variant's bundles for Google Play, the only key its release build signs with. `linkHosts` are
 * the apex and the wallet host whose links open the app (internal-docs/mobile/README.md, "Links").
 * `zkmoneyApi` is zkmoney-api on the variant's tier, which names the oldest build that may still
 * run, and `stores` are the variant's own pages that the Update screen opens (internal-docs/mobile/README.md,
 * "Mandatory updates"). `features` are the features the variant's build turns on, which the app
 * reads as `src/logic/features/features.ts` says. The page the variant bundles turns
 * `multiPasskey` on or off by its own build (mobile-engine's `multiPasskeyOf`), and
 * test/release.test.ts checks that the two agree.
 */
export const VARIANTS = {
  staging: {
    icons: {
      light: "./assets/staging/icon.png",
      dark: "./assets/staging/icon-dark.png",
      tinted: "./assets/staging/icon-tinted.png",
      foreground: "./assets/staging/adaptive-icon-foreground.png",
      background: "./assets/staging/adaptive-icon-background.png",
      monochrome: "./assets/staging/adaptive-icon-monochrome.png",
    },
    bundleIdentifier: "money.zk.mobile.staging",
    // The staging app runs on the dev tier, so it shares accounts with wallet.dev.zk.money.
    passkeyDomain: "dev.zk.money",
    uploadCertificate:
      "FA:AA:FD:87:90:EF:7C:B4:E5:9A:15:6C:41:DD:78:EE:54:6A:F2:7A:0E:28:E6:10:17:AE:F0:F2:B2:92:CA:D6",
    linkHosts: { apex: "dev.zk.money", wallet: "wallet.dev.zk.money" },
    zkmoneyApi: "https://api.dev.zk.money",
    // Staging ships to TestFlight alone, and to Play's internal track.
    stores: {
      ios: "https://beta.itunes.apple.com/v1/app/6836748899",
      android: "https://play.google.com/store/apps/details?id=money.zk.mobile.staging",
    },
    features: { multiPasskey: true, searchDock: true },
  },
  production: {
    icons: {
      light: "./assets/icon.png",
      dark: "./assets/icon-dark.png",
      tinted: "./assets/icon-tinted.png",
      foreground: "./assets/adaptive-icon-foreground.png",
      background: "./assets/adaptive-icon-background.png",
      monochrome: "./assets/adaptive-icon-monochrome.png",
    },
    bundleIdentifier: "money.zk.mobile",
    passkeyDomain: "auth.zk.money",
    uploadCertificate:
      "85:22:D2:81:4E:89:E2:DD:02:35:11:58:F0:66:8D:A6:9C:B4:76:32:2F:DC:41:E6:AF:84:D7:E0:26:23:ED:43",
    linkHosts: { apex: "zk.money", wallet: "wallet.zk.money" },
    zkmoneyApi: "https://api.zk.money",
    stores: {
      ios: "https://apps.apple.com/app/id6838345195",
      android: "https://play.google.com/store/apps/details?id=money.zk.mobile",
    },
    // Off in production until the multi-passkey flow ships there (Théo, 2026-12-16).
    features: { multiPasskey: false, searchDock: true },
  },
}

const variant = process.env.APP_VARIANT || "staging"
if (!Object.hasOwn(VARIANTS, variant)) {
  throw new Error(`APP_VARIANT is "${variant}"; set it to ${Object.keys(VARIANTS).join(" or ")}`)
}
const {
  icons,
  bundleIdentifier,
  passkeyDomain,
  uploadCertificate,
  linkHosts,
  zkmoneyApi,
  stores,
  features,
} = VARIANTS[variant as keyof typeof VARIANTS]
const now = new Date()
// TEST ONLY: the server whose silent pushes wake transfer-check (TransferCheck.swift). A build
// without it is unchanged: no switch, and no push entitlement, so signing needs no Push
// Notifications capability. Prebuild recreates ios/ each time, so nothing stays from a push build.
const pushServer = process.env.TRANSFER_CHECK_PUSH_SERVER

// The pages each host opens the app on, as its apple-app-site-association and Digital Asset Links
// name them (iac), each with a payee's `/pay/<tag>`. Every other page, `/claim` included, stays in
// the browser.
const LINK_PAGES: [host: string, paths: string[]][] = [
  [linkHosts.apex, ["/p", "/r", "/connect"]],
  [linkHosts.wallet, ["/link", "/p", "/request", "/r", "/connect"]],
]

const config: ExpoConfig = {
  name: "zk.money",
  slug: "zkmoney",
  owner: "zkmoney",
  extra: {
    eas: { projectId: "694e3dd1-0183-49b7-8383-65dd942ec4a3" },
    // Read through expo-constants (App.tsx, src/logic/appUpdate/appUpdate.ts).
    appUpdate: { minimumVersionUrl: `${zkmoneyApi}/v1/app/minimum-version`, stores },
    // Read through expo-constants (App.tsx), and fixed for the build.
    features,
  },
  version: "0.1.1",
  orientation: "portrait",
  icon: icons.light,
  userInterfaceStyle: "automatic",
  platforms: ["ios", "android"],
  ios: {
    supportsTablet: false,
    bundleIdentifier,
    buildNumber: now.toISOString().slice(0, 16).replace(/\D/g, ""),
    appleTeamId: "YL5MS3Z639",
    associatedDomains: [
      `webcredentials:${passkeyDomain}`,
      ...LINK_PAGES.map(([host]) => `applinks:${host}`),
    ],
    config: { usesNonExemptEncryption: false },
    ...(pushServer ? { entitlements: { "aps-environment": "development" } } : {}),
    infoPlist: {
      CFBundleURLTypes: [],
      // The words under iOS's question the first time the app asks for Face ID. Proposed copy:
      // staging's words, which name a phone key's payments.
      NSFaceIDUsageDescription: features.multiPasskey
        ? "zk.money uses Face ID to open your wallet and approve payments on this phone."
        : "zk.money uses Face ID to open your wallet on this phone.",
      // On iOS 26 and later a payment runs on past the background time as a continued processing
      // task, one identifier each. The mode may be unneeded, which a phone has yet to show
      // (internal-docs/mobile/README.md, "Leaving the app").
      // TEST ONLY: `fetch` and the second identifier are transfer-check's background app refresh
      // task, and `remote-notification` its silent push (TransferCheck.swift).
      UIBackgroundModes: ["processing", "fetch", ...(pushServer ? ["remote-notification"] : [])],
      BGTaskSchedulerPermittedIdentifiers: [
        `${bundleIdentifier}.work.*`,
        `${bundleIdentifier}.transfer-check`,
      ],
      ...(pushServer ? { TransferCheckPushServer: pushServer } : {}),
    },
    privacyManifests: {
      NSPrivacyTracking: false,
      NSPrivacyTrackingDomains: [],
      NSPrivacyCollectedDataTypes: [
        {
          NSPrivacyCollectedDataType: "NSPrivacyCollectedDataTypeOtherFinancialInfo",
          NSPrivacyCollectedDataTypeLinked: true,
          NSPrivacyCollectedDataTypeTracking: false,
          NSPrivacyCollectedDataTypePurposes: ["NSPrivacyCollectedDataTypePurposeAnalytics"],
        },
        {
          NSPrivacyCollectedDataType: "NSPrivacyCollectedDataTypeCoarseLocation",
          NSPrivacyCollectedDataTypeLinked: true,
          NSPrivacyCollectedDataTypeTracking: false,
          NSPrivacyCollectedDataTypePurposes: ["NSPrivacyCollectedDataTypePurposeAnalytics"],
        },
        {
          NSPrivacyCollectedDataType: "NSPrivacyCollectedDataTypeDeviceID",
          NSPrivacyCollectedDataTypeLinked: true,
          NSPrivacyCollectedDataTypeTracking: false,
          NSPrivacyCollectedDataTypePurposes: [
            "NSPrivacyCollectedDataTypePurposeAnalytics",
            "NSPrivacyCollectedDataTypePurposeAppFunctionality",
          ],
        },
        {
          NSPrivacyCollectedDataType: "NSPrivacyCollectedDataTypeProductInteraction",
          NSPrivacyCollectedDataTypeLinked: true,
          NSPrivacyCollectedDataTypeTracking: false,
          NSPrivacyCollectedDataTypePurposes: ["NSPrivacyCollectedDataTypePurposeAnalytics"],
        },
        {
          NSPrivacyCollectedDataType: "NSPrivacyCollectedDataTypeOtherDiagnosticData",
          NSPrivacyCollectedDataTypeLinked: true,
          NSPrivacyCollectedDataTypeTracking: false,
          NSPrivacyCollectedDataTypePurposes: [
            "NSPrivacyCollectedDataTypePurposeAnalytics",
            "NSPrivacyCollectedDataTypePurposeAppFunctionality",
          ],
        },
      ],
      NSPrivacyAccessedAPITypes: [
        {
          NSPrivacyAccessedAPIType: "NSPrivacyAccessedAPICategoryDiskSpace",
          NSPrivacyAccessedAPITypeReasons: ["E174.1"],
        },
      ],
    },
    icon: { light: icons.light, dark: icons.dark, tinted: icons.tinted },
  },
  android: {
    package: bundleIdentifier,
    versionCode: versionCode(now),
    allowBackup: false,
    // One filter per host: Android joins every `<data>` in a filter, so one filter for both hosts
    // would also open the wallet's pages on the apex. No filter names a custom scheme.
    intentFilters: LINK_PAGES.map(([host, paths]) => ({
      action: "VIEW",
      autoVerify: true,
      category: ["BROWSABLE", "DEFAULT"],
      data: [
        ...paths.map((path) => ({ scheme: "https", host, path })),
        { scheme: "https", host, pathPattern: "/pay/..*" },
      ],
    })),
    blockedPermissions: [
      "android.permission.SYSTEM_ALERT_WINDOW",
      "android.permission.READ_EXTERNAL_STORAGE",
      "android.permission.WRITE_EXTERNAL_STORAGE",
    ],
    adaptiveIcon: {
      foregroundImage: icons.foreground,
      backgroundImage: icons.background,
      monochromeImage: icons.monochrome,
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
    ["./plugins/withAndroidRelease", { uploadCertificate }],
    "./plugins/withAndroidLargeScreens",
    "./plugins/withCheckProcess",
    // Before expo-widgets, so its Xcode edit runs after expo-widgets made the widget's target.
    ["./plugins/withLiveActivityIcon", { icon: icons.light }],
    "expo-widgets",
  ],
}

export default config
