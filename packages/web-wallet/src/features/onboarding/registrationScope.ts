/**
 * The registration stores of an account the session has not switched to. A tag change mints the
 * next account from the current one, so its pending record, deposit seed and NameClaim go under its
 * own storage id while the current session stays committed; the app-wide stores keep writing under
 * the active one.
 */
import { NameClaimStore, PendingRegistrationStore, SIPADepositStore } from "@obsidion/front-core"
import { WebStorageAdapter } from "../../platform/storage/WebStorageAdapter"

export interface RegistrationScope {
  storageId: string
  /** The passkey the sweep installs on the account: the new account's, not the session's. */
  credentialId: string
  pendingStore: PendingRegistrationStore
  nameClaims: NameClaimStore
  deposits: SIPADepositStore
}

export async function registrationScope(
  storageId: string,
  credentialId: string,
): Promise<RegistrationScope> {
  const storage = new WebStorageAdapter(() => storageId)
  const scope: RegistrationScope = {
    storageId,
    credentialId,
    pendingStore: new PendingRegistrationStore(storage),
    nameClaims: new NameClaimStore(storage),
    deposits: new SIPADepositStore(storage),
  }
  await Promise.all([scope.pendingStore.load(), scope.deposits.load()])
  return scope
}
