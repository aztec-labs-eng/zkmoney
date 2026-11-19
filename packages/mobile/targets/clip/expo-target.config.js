// App Clip spike (capy/app-clip-spike, AZT-276). Not for release: it measures what a clip weighs.
const { appClipEntitlements } = require("../clip-entitlements")

/** @type {import('@bacons/apple-targets/app.plugin').ConfigFunction} */
module.exports = (config) => ({
  type: "clip",
  bundleIdentifier: ".clip",
  displayName: "zk.money",
  icon: "../../assets/icon.png",
  // The native prover, and so the app, loads on no earlier iOS (docs/mobile/README.md#proving).
  deploymentTarget: "18.4",
  entitlements: appClipEntitlements(config),
  // Runs the app's own JavaScript, bundled by the app's "Bundle React Native code and images" phase.
  exportJs: true,
})
