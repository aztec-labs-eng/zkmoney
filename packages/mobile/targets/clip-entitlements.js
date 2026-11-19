// The App Clip spike's entitlements (capy/app-clip-spike, AZT-276). An unsigned build carries
// them for the record only. A clip opens from wallet.zk.money, and asks for passkeys of the same
// domain as the app build it ships in.
const CLIP_DOMAIN = "wallet.zk.money"

/** @param {import('expo/config').ExpoConfig} config */
exports.appClipEntitlements = (config) => ({
  "com.apple.developer.associated-domains": [
    `appclips:${CLIP_DOMAIN}`,
    ...(config.ios?.associatedDomains ?? []).filter((domain) =>
      domain.startsWith("webcredentials:"),
    ),
  ],
})
