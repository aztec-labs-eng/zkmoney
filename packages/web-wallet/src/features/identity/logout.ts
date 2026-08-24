import { clearActiveStorage } from "../../platform/storage/activeStorage"
import { clearWalletIdentity } from "./walletIdentity"

/**
 * Local sign-out. The passkey and the on-chain claim survive, so /enter brings the account back.
 * A full reload, not a route change: the in-memory MSK and the front-core store singletons cache
 * the signed-out account's state and would leak it into the next account on this browser.
 */
export function logout(): void {
  clearWalletIdentity()
  clearActiveStorage()
  location.assign("/claim")
}
