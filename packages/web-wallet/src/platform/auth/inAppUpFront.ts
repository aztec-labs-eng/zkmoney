import { currentInAppUpFront, type InAppUpFront } from "@obsidion/passkey-web"
import { hasOpeningBreadcrumb } from "./WebPasskeyIdentityMap"
import type { DeviceState } from "../storage/deviceKeys"

export function walletInAppUpFront(device: DeviceState, rpId: string): InAppUpFront | undefined {
  const mode = currentInAppUpFront()
  if (!mode || hasOpeningBreadcrumb(device.passkeyMap, rpId) || device.credentialId)
    return undefined
  return mode
}
