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
  // @bacons/apple-targets bundles the app's JavaScript into every clip unless told not to.
  exportJs: false,
})
