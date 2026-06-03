const { withEntitlementsPlist } = require("expo/config-plugins")

const ICLOUD_SERVICES = ["CloudDocuments"]

/**
 * Adds the iCloud Documents capability + a custom ubiquity container so the
 * XMTP archive-backup feature can write an encrypted blob to the user's iCloud.
 *
 * The committed `ios/walletmobile/*.entitlements` files are the source of truth
 * for the normal `expo run:ios` flow (the iOS project is committed, not
 * regenerated per build). This plugin reproduces the same entitlement keys when
 * the project is regenerated via `expo prebuild --clean`, so the capability is
 * not silently lost.
 *
 * NOTE: the matching iCloud container(s) must be created and assigned to the
 * app id in the Apple Developer portal — that step is manual, because local
 * `expo run:ios` builds do not auto-sync capabilities the way EAS does. The
 * Debug build variant uses a DISTINCT container (`iCloud.<id>.debug`, kept in
 * `ios/walletmobile/walletmobileDebug.entitlements`) so a debug build can never
 * read or overwrite a production archive; this plugin only reproduces the
 * Release container on `expo prebuild --clean`.
 */
module.exports = function withICloudContainer(config, props = {}) {
  const containerId =
    props.containerId ?? `iCloud.${config.ios && config.ios.bundleIdentifier}`
  return withEntitlementsPlist(config, (cfg) => {
    cfg.modResults["com.apple.developer.icloud-container-identifiers"] = [containerId]
    cfg.modResults["com.apple.developer.ubiquity-container-identifiers"] = [containerId]
    cfg.modResults["com.apple.developer.icloud-services"] = ICLOUD_SERVICES
    return cfg
  })
}
