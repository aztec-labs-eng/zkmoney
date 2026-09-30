/**
 * The wallet half of `walletPresence.ts` in `@obsidion/passkey-web`: the campaign's queue page
 * reads the tag written here and offers "Open wallet" rather than "Buy" to a user who already
 * started in this browser's wallet.
 */
import { PendingRegistrationStore, isTerminalRegistrationPhase } from "@obsidion/front-core"
import { sharedCookieDomain, walletPresenceCookie } from "@obsidion/passkey-web"
import { getConfig } from "../../config/env"
import { webStorage } from "../../platform/storage/WebStorageAdapter"
import { loadWalletIdentity } from "./walletIdentity"

const pendingStore = () => PendingRegistrationStore.get(webStorage)

/** The entered account's tag, else a registration still under way in this browser. */
function heldTag(): string | null {
  return (
    loadWalletIdentity()?.handle ??
    pendingStore()
      .list()
      .find((r) => !isTerminalRegistrationPhase(r.phase))?.tag ??
    null
  )
}

/** Never throws: a sign-out or a registration must not fail over it. */
export function publishWalletPresence(tag?: string | null): void {
  try {
    const campaignUrl = getConfig().campaignUrl
    if (!campaignUrl) return
    const domain = sharedCookieDomain(location.hostname, new URL(campaignUrl).hostname)
    if (domain === null) return
    document.cookie = walletPresenceCookie(
      tag === undefined ? heldTag() : tag,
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
