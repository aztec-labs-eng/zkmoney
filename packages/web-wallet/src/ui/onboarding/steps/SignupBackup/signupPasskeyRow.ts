import { providerNameFor, providerSlugFor } from "@obsidion/passkey-web"
import type { SignupPasskey } from "@obsidion/wallet-features/flows/onboarding/signupTransition"
import copy from "@obsidion/wallet-features/onboarding/steps/SignupBackup/SignupBackup.copy"

export function signupPasskeyRow(passkey: SignupPasskey): { name: string; detail?: string } {
  if (passkey.securityKey)
    return { name: copy.passkey.securityKey, detail: copy.passkey.securityKeyDetail }
  const manager = providerNameFor(passkey.aaguid)
  if (passkey.deviceBound === undefined && manager === undefined)
    return { name: copy.passkey.unknown }
  if (passkey.deviceBound)
    return { name: manager ?? copy.passkey.thisDevice, detail: copy.passkey.thisDeviceDetail }
  return {
    name: manager ?? copy.passkey.manager,
    detail:
      providerSlugFor(passkey.aaguid) === "icloud_keychain"
        ? copy.passkey.apple
        : copy.passkey.synced,
  }
}

export const signupPasskeyManager = (passkey: SignupPasskey): string | undefined =>
  passkey.securityKey ? undefined : providerNameFor(passkey.aaguid)
