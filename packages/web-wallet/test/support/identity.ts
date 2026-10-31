import { openDatabase } from "@obsidion/front-core"
import { writeDeviceKeys } from "../../src/platform/storage/deviceKeys"
import { opfsBackend } from "../../src/platform/storage/walletStorage"
import {
  clearWalletIdentity,
  saveWalletIdentity,
  type WalletIdentity,
} from "../../src/session/account"

const ADDRESS = `0x${"1d".repeat(32)}`

/** The device's entered account as onboarding saves it, or none. */
export async function setIdentity(identity?: Partial<WalletIdentity> | null) {
  if (!identity) return clearWalletIdentity()
  await saveWalletIdentity({ address: ADDRESS, claimedAt: 1, ...identity })
}

/** The entered account and the passkey record that opened it under `rpId`. */
export async function seedOnboarded(identity: Partial<WalletIdentity>, rpId: string) {
  await setIdentity(identity)
  const entry = { rpId, l2Address: identity.address ?? ADDRESS, isMskRoot: true, createdAt: 1 }
  await writeDeviceKeys(openDatabase(opfsBackend), {
    passkeyMap: JSON.stringify({ version: 1, entries: { cred: entry } }),
  })
}
