import { webStorage } from "../../platform/storage/WebStorageAdapter"

/** One key per account: `:<l2 address>` follows. */
const ENTERED_KEY_PREFIX = "onboarding.walletEntered"

/**
 * Marks that this browser entered the wallet on the account from signup, and says whether that is
 * the first time. The mark is kept with the account's data, like the pending registration, so
 * resuming a registration after logging out of it is a return, not a new entry. It never leaves
 * the device.
 */
export async function firstWalletEntry(address: string): Promise<boolean> {
  const key = `${ENTERED_KEY_PREFIX}:${address.toLowerCase()}`
  try {
    if ((await webStorage.getItem(key)) !== null) return false
    await webStorage.setItem(key, "1")
    return true
  } catch {
    // Storage that cannot be read cannot tell a return from a first entry.
    return false
  }
}
