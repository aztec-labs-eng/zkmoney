/**
 * The wallet half of `walletPresence.ts` in `@obsidion/passkey-web`: the campaign's queue page
 * reads the flag written here and offers "Open wallet" rather than "Buy" to a user who already
 * started in this browser's wallet.
 */
import { PendingRegistrationStore, isTerminalRegistrationPhase } from "@obsidion/front-core"
import { sharedCookieDomain, walletPresenceCookie } from "@obsidion/passkey-web"
import { getConfig } from "../../config/env"
import { webStorage } from "../../platform/storage/WebStorageAdapter"
import { loadWalletIdentity } from "./walletIdentity"

const pendingStore = () => PendingRegistrationStore.get(webStorage)

/** An entered account, or a registration still under way in this browser. */
function started(): boolean {
  return (
    loadWalletIdentity() !== null ||
    pendingStore()
      .list()
      .some((r) => !isTerminalRegistrationPhase(r.phase))
  )
}

/** Never throws: a sign-out or a registration must not fail over it. */
export function publishWalletPresence(present?: boolean): void {
  try {
    const campaignUrl = getConfig().campaignUrl
    if (!campaignUrl) return
    const domain = sharedCookieDomain(location.hostname, new URL(campaignUrl).hostname)
    if (domain === null) return
    document.cookie = walletPresenceCookie(
      present ?? started(),
      domain,
      location.protocol === "https:",
    )
  } catch (err) {
    console.warn("[walletPresence] not published", err)
  }
}

/** Publishes now and whenever a registration record changes. */
export function watchWalletPresence(): () => void {
  publishWalletPresence()
  return pendingStore().onListChanged(() => publishWalletPresence())
}
