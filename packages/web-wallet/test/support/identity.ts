import { writeDeviceKeys } from "../../src/platform/storage/deviceKeys"
import {
  clearWalletIdentity,
  saveWalletIdentity,
  type WalletIdentity,
} from "../../src/session/account"

export const IDENTITY_ADDRESS = `0x${"1d".repeat(32)}`

/** The device's entered account, as onboarding saves it. */
export const seedIdentity = (identity: Partial<WalletIdentity> = {}) =>
  saveWalletIdentity({ address: IDENTITY_ADDRESS, claimedAt: 1, ...identity })

/** The entered account and the passkey record that opened it under `rpId`. */
export async function seedOnboarded(identity: Partial<WalletIdentity>, rpId: string) {
  await seedIdentity(identity)
  const l2Address = identity.address ?? IDENTITY_ADDRESS
  const entry = {
    credentialId: "cred",
    rpId,
    l2Address,
    pubkey: "0x",
    isMskRoot: true,
    createdAt: 1,
  }
  await writeDeviceKeys({ passkeyMap: JSON.stringify({ version: 1, entries: { cred: entry } }) })
}

/** Saves `identity`, or clears the device's when there is none. */
export async function setIdentity(identity?: Partial<WalletIdentity> | null) {
  if (identity) await seedIdentity(identity)
  else clearWalletIdentity()
}
