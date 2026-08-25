/**
 * Keeps this browser's groups in step with the invite rail. Two directions, both driven off
 * `RequestStorage` so nothing new has to be received or stored:
 *
 *  - Inbound: any row carrying a roster announcement materialises or updates the group, which is
 *    how a member's device comes to hold the same roster the creator does.
 *  - Outbound: a join that lands on a group this browser created fills in that member's signing key
 *    and address, then re-states the roster to everyone. Until a member's key has reached a device,
 *    that device drops their entries — so the re-announcement is what makes the ledger verifiable
 *    in every direction.
 *
 * Re-announcing is idempotent and deduped per session by the roster it announced, so a storage
 * event storm cannot turn into a message storm.
 */
import { useEffect } from "react"
import { getActiveNetworkId, RequestStorage, resolveAssetConstants } from "@obsidion/front-core"
import { getConfig } from "../../config/env"
import { getRequestBroadcaster } from "../../platform/xmtp/xmtpLifecycle"
import { resolveXmtpAddress } from "../contacts/requestActions"
import { loadWalletIdentity } from "../identity/walletIdentity"
import { usePaylinkDeps } from "../paylink/usePaylinkDeps"
import { announceGroupRoster, type GroupXmtpDeps } from "./groupInvites"
import { encodeGroupManifest } from "./groupManifest"
import { applyGroupJoins, syncGroupsFromRequests } from "./groupSync"

/** Rosters already announced this session, so a re-read does not re-send. */
const announced = new Set<string>()

export function GroupSyncMount(): null {
  const deps = usePaylinkDeps()
  const tokenAddress = deps?.tokenService?.tokenAddress?.toString()

  useEffect(() => {
    if (!getConfig().splitLinksEnabled) return
    const xmtpDeps = (): GroupXmtpDeps | null => {
      const requesterTag = loadWalletIdentity()?.handle
      const networkId = getActiveNetworkId()
      if (!requesterTag || !tokenAddress || !networkId) return null
      const asset = resolveAssetConstants(getConfig().network).DAI
      return {
        broadcaster: getRequestBroadcaster(),
        resolveXmtpAddress,
        requesterTag,
        networkId,
        token: { address: tokenAddress, symbol: asset.symbol, decimals: asset.decimals },
        store: RequestStorage.get(),
        origin: location.origin,
      }
    }

    const sync = async () => {
      const rows = await RequestStorage.get()
        .list()
        .catch(() => [])
      syncGroupsFromRequests(localStorage, rows)
      const updated = applyGroupJoins(localStorage, rows)
      const xmtp = xmtpDeps()
      if (!xmtp) return
      for (const group of updated) {
        const fingerprint = encodeGroupManifest({
          groupId: group.groupId,
          ...(group.name ? { name: group.name } : {}),
          members: group.members,
        })
        if (announced.has(fingerprint)) continue
        announced.add(fingerprint)
        await announceGroupRoster(group, xmtp).catch(() => {})
      }
    }

    void sync()
    return RequestStorage.get().subscribe(() => void sync())
  }, [tokenAddress])

  return null
}
