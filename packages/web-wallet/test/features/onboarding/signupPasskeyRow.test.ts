// How Home and the sign-up's cards name a passkey: where it lives, then how far it reaches.
import { describe, expect, it } from "vitest"
import {
  APPLE_ICLOUD_AAGUID,
  LEDGER_NANO_X_AAGUID,
  ONEPASSWORD_AAGUID,
} from "@obsidion/core/constants"
import type { SignupPasskey } from "@obsidion/wallet-features/flows/onboarding/signupTransition"
import copy from "@obsidion/wallet-features/onboarding/steps/SignupBackup/SignupBackup.copy"
import { selectAccountPasskeys } from "../../../src/app/signupBackup"
import { signupPasskeyRow } from "../../../src/ui/onboarding/steps/SignupBackup/signupPasskeyRow"
import type { DeviceState } from "../../../src/platform/storage/deviceKeys"

const RP = "zk.money"

describe("signupPasskeyRow", () => {
  it.each<[string, SignupPasskey, { name: string; detail?: string }]>([
    [
      "1Password",
      { aaguid: ONEPASSWORD_AAGUID, securityKey: false, deviceBound: false },
      { name: "1Password", detail: copy.passkey.synced },
    ],
    [
      "a Ledger",
      { aaguid: LEDGER_NANO_X_AAGUID, securityKey: true, deviceBound: true },
      { name: copy.passkey.securityKey, detail: copy.passkey.securityKeyDetail },
    ],
    [
      "iCloud Keychain",
      { aaguid: APPLE_ICLOUD_AAGUID, securityKey: false, deviceBound: false },
      { name: "Apple Passwords", detail: copy.passkey.apple },
    ],
    [
      "this device",
      { securityKey: false, deviceBound: true },
      { name: copy.passkey.thisDevice, detail: copy.passkey.thisDeviceDetail },
    ],
    ["a passkey nothing recorded places", { securityKey: false }, { name: copy.passkey.unknown }],
  ])("names %s", (_, passkey, row) => {
    expect(signupPasskeyRow(passkey)).toEqual(row)
  })

  it("names a passkey this browser recorded no facts for plainly, with no reach", () => {
    const entry = { rpId: RP, createdAt: 1, credentialId: "root", pubkey: "01", isMskRoot: true }
    const device = {
      credentialId: "root",
      passkeyMap: JSON.stringify({ version: 1, entries: { root: entry } }),
    } as DeviceState
    const { root } = selectAccountPasskeys(device, RP)
    expect(root && signupPasskeyRow(root)).toEqual({ name: copy.passkey.unknown })
  })
})
