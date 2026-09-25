/**
 * The root, for a visitor. A bare `/` on a browser holding no wallet is someone arriving, and the
 * campaign's landing is where they arrive; it is decided here, before the wallet boots, so the
 * landing shows at once. Anything the wallet can act on keeps the visit: an identity (a nameless
 * one registers from Home; a queued one is bounced by its gate, not here), a registration in
 * flight, or a query one of the wallet's own flows reads.
 */
import { PendingRegistrationStore } from "@obsidion/front-core"
import { webStorage } from "../../platform/storage/WebStorageAdapter"
import { loadWalletIdentity } from "../identity/walletIdentity"

const WALLET_QUERY = ["demo", "resume", "recovery", "entry", "campaign", "next"]

/** Where a visit to `location` goes instead of the wallet, or null to boot the wallet. */
export async function visitorHomeUrl(
  location: { pathname: string; search: string },
  campaignUrl: string,
): Promise<string | null> {
  if (!campaignUrl || location.pathname !== "/") return null
  const params = new URLSearchParams(location.search)
  if (WALLET_QUERY.some((key) => params.has(key))) return null
  if (loadWalletIdentity()) return null
  const pending = PendingRegistrationStore.get(webStorage)
  await pending.load()
  if (pending.current()) return null
  return `${campaignUrl}/${location.search}`
}
