import { getConfig } from "../../config/env"
import { PASSKEY_ENVIRONMENT_KEY } from "../../platform/auth/passkeyEnvironment"
import { peekAuthService } from "../../platform/auth/useAuthenticator"
import { WebPasskeyIdentityMap } from "../../platform/auth/WebPasskeyIdentityMap"
import { SESSION_TUPLE_KEYS, withSessionLock } from "../../platform/storage/activeStorage"
import { webStorage } from "../../platform/storage/WebStorageAdapter"
import { CONNECT_STASH_KEY } from "../contacts/connectReceive"
import { clearClaimStash } from "../paylink/claimStash"
import { signOutNow } from "./signOut"

/**
 * Make this browser forget every account on it: every account namespace (local activity,
 * contacts, preferences), the session, every account-level `webwallet.*` key (identity, admission,
 * registration terms and notices, deposit caches, preferences), the passkey breadcrumbs, and this
 * tab's claim and connect stashes. The device-level keys survive: the config profile, consent, the
 * network selection, the passkey-environment record, and the note database in OPFS, so the next
 * visit asks for the phone and balances resync. The whole sweep runs under the session lock, so no
 * tab's commit lands between the namespaces going and the session going. Always ends in a reload,
 * like logout: the store singletons cache the old account.
 */
export async function forgetThisBrowser(): Promise<void> {
  const service = peekAuthService()
  try {
    service?.lockOut()
    await withSessionLock(async () => {
      webStorage.clearAllNamespaces()
      signOutNow({}, service)
      for (const key of Object.keys(localStorage)) {
        if (
          key.startsWith("webwallet.") &&
          key !== PASSKEY_ENVIRONMENT_KEY &&
          !SESSION_TUPLE_KEYS.includes(key)
        ) {
          localStorage.removeItem(key)
        }
      }
      clearClaimStash()
      sessionStorage.removeItem(CONNECT_STASH_KEY)
      await new WebPasskeyIdentityMap(webStorage, getConfig().rpId).clear()
    })
  } finally {
    location.assign("/claim")
  }
}
