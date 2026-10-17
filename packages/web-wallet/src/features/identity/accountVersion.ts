/**
 * The version an account is known to be current on in this browser: the deployment the profile
 * pinned when the account was created here, or when a complete check last found nothing for it to
 * upgrade. Any other version, a later one included, reads as not current until its own check says so.
 */
import { useSyncExternalStore } from "react"
import { getConfig } from "../../config/env"
import { createExternalState } from "../../lib/externalState"
import { walletStorage } from "../../platform/storage/walletStorage"

const key = (account: string) => `webwallet.version/${account.toLowerCase()}`
const pinned = () => getConfig().oxideProfile.portal.toLowerCase()
const changes = createExternalState(0)

export function onCurrentVersion(account: string): boolean {
  return walletStorage.getItem(key(account)) === pinned()
}

export function markCurrentVersion(account: string): void {
  if (onCurrentVersion(account)) return
  walletStorage.setItem(key(account), pinned())
  changes.set(changes.get() + 1)
}

export function useOnCurrentVersion(account: string | undefined): boolean {
  useSyncExternalStore(changes.subscribe, changes.get)
  return !!account && onCurrentVersion(account)
}
