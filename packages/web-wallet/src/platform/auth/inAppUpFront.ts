import { currentInAppUpFront, type InAppUpFront } from "./passkey/browser/inAppBrowser"
import { hasOpeningBreadcrumb } from "./WebPasskeyIdentityMap"
import type { DeviceState } from "../storage/deviceKeys"

/**
 * What an app's built-in browser is told before the wallet's first passkey prompt, unless a
 * passkey already worked in this browser: a record of a passkey that opens a wallet on the site,
 * or the credential the session was entered with. The address is not trusted.
 */
export function walletInAppUpFront(device: DeviceState, rpId: string): InAppUpFront | undefined {
  const mode = currentInAppUpFront()
  if (!mode || hasOpeningBreadcrumb(device.passkeyMap, rpId) || device.credentialId)
    return undefined
  return mode
}
