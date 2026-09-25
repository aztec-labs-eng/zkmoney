/** One key per account: `:<l2 address>` follows. */
const ENTERED_KEY_PREFIX = "webwallet.walletEntered"

/**
 * Marks that this browser entered the wallet on the account from signup, and says whether that is
 * the first time. The mark outlives sign-out, like the pending registration, so resuming a
 * registration after logging out of it is a return, not a new entry. It never leaves the device.
 */
export function firstWalletEntry(address: string): boolean {
  const key = `${ENTERED_KEY_PREFIX}:${address.toLowerCase()}`
  try {
    if (localStorage.getItem(key) !== null) return false
    localStorage.setItem(key, "1")
    return true
  } catch {
    // Storage that cannot be read cannot tell a return from a first entry.
    return false
  }
}
