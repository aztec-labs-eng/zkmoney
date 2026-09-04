import { getConfig } from "../../config/env"
import { WebPasskeyIdentityMap } from "../../platform/auth/WebPasskeyIdentityMap"
import { webStorage } from "../../platform/storage/WebStorageAdapter"
import { clearClaimStash } from "../paylink/claimStash"
import { signOut } from "./signOut"

/**
 * Make this browser forget every account on it: every account namespace (local activity,
 * contacts, preferences), the session, the passkey breadcrumbs, and this tab's claim stash. The
 * passkeys, the on-chain accounts, and the note database in OPFS survive, so the next visit asks
 * for the phone and balances resync. A reload, like logout: the store singletons cache the old
 * account.
 */
export async function forgetThisBrowser(): Promise<void> {
  webStorage.clearAllNamespaces()
  signOut()
  await new WebPasskeyIdentityMap(webStorage, getConfig().rpId).clear()
  clearClaimStash()
  location.assign("/claim")
}
