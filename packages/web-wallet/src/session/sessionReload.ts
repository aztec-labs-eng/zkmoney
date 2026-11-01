import { reloadPage } from "../platform/storage/walletStorage"
import { servesAnotherAccount, type Session } from "./session"
import { stillCommitted } from "./stillCommitted"
import { clearWalletIdentity, loadWalletIdentity } from "./account"

/**
 * Account stores load once per page. A sign-in that committed another account than the one this
 * page served, even after a sign-out in between, must replace the document before anything is
 * written, or the first write carries that account's records into the new one's storage. The committed session opens the reloaded page from
 * its cached key. An entered identity that is not the committed account's goes first. `own` is
 * the session the sign-in started under.
 */
export function reloadIfSessionSwitched(own: Session, l2Address: string): boolean {
  const identity = loadWalletIdentity()
  if (identity && identity.address.toLowerCase() !== l2Address.toLowerCase()) clearWalletIdentity()
  if (
    own.auth.recordsStale() ||
    servesAnotherAccount(own.device) ||
    (own.namespace.id !== null && !stillCommitted(own))
  ) {
    void reloadPage()
    return true
  }
  return false
}
