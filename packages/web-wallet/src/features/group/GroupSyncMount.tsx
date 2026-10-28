/**
 * Keeps this browser's groups in step with the invite rail. Two directions, both driven off
 * the requests store so nothing new has to be received or stored:
 *
 *  - Inbound: any row carrying a roster announcement materialises or updates the group, which is
 *    how a member's device comes to hold the same roster the creator does.
 *  - Outbound: a join that lands on a group this browser created fills in that member's signing key
 *    and address, then re-states the roster to everyone. Until a member's key has reached a device,
 *    that device parks their entries — so the re-announcement is what makes the ledger verifiable
 *    in every direction.
 *
 * Re-announcing is idempotent and deduped per session by the roster every member received, so a
 * storage event storm cannot turn into a message storm, and a send that failed is retried.
 *
 * Pots started in a group arrive on the ledger rail, and pots delivered in chat on the invite rail;
 * each one this wallet is in joins its links. Messages parked for a pot or member this device did
 * not know yet are re-run whenever either rail changes. Group and pot messages that did not reach a
 * member go out from the outbox.
 */
import { useEffect } from "react"
import { getActiveNetworkId, resolveAssetConstants } from "@obsidion/front-core"
import { getConfig } from "../../config/env"
import {
  getRequestBroadcaster,
  replayParkedRequests,
  subscribeXmtpUiState,
} from "../../platform/xmtp/xmtpLifecycle"
import { resolveXmtpAddress } from "../contacts/requestActions"
import { loadWalletIdentity } from "../identity/walletIdentity"
import { usePaylinkDeps } from "../paylink/usePaylinkDeps"
import { announceOwedRosters, groupXmtpDeps, type GroupXmtpDeps } from "./groupInvites"
import { attachDeliveredPots, attachGroupPots } from "./groupPot"
import { ledgerStore } from "./groupActions"
import { sendOrQueue, startOutboxFlusher } from "./messageOutbox"
import { applyGroupJoins, syncGroupsFromRequests } from "./groupSync"
import { session } from "../../platform/session"
import { accountLocalStorage } from "../../platform/storage/accountLocalStorage"

/** Members each roster reached this session; see `announceOwedRosters`. */
const announced = new Set<string>()

export function GroupSyncMount(): null {
  const deps = usePaylinkDeps()
  const tokenAddress = deps?.tokenService?.tokenAddress?.toString()

  useEffect(() => {
    if (!getConfig().splitLinksEnabled) return
    const xmtpDeps = (): GroupXmtpDeps | null =>
      groupXmtpDeps({
        tokenAddress,
        requesterTag: loadWalletIdentity()?.handle,
        networkId: getActiveNetworkId(),
        token: resolveAssetConstants(getConfig().network).DAI,
        broadcaster: getRequestBroadcaster(),
        sendOrQueue,
        resolveXmtpAddress,
        store: session().requests,
        origin: location.origin,
      })

    const sync = async () => {
      const rows = await session().requests.all().then((rows) => [...rows])
        .catch(() => [])
      attachDeliveredPots(rows)
      syncGroupsFromRequests(accountLocalStorage, rows)
      const updated = applyGroupJoins(accountLocalStorage, rows)
      void replayParkedRequests()
      const xmtp = xmtpDeps()
      if (xmtp) await announceOwedRosters(updated, xmtp, announced).catch(() => {})
    }
    const attach = async () => {
      await attachGroupPots()
      void replayParkedRequests()
    }

    void sync()
    void attach()
    const stops = [
      session().requests.view.subscribe(() => void sync()),
      ledgerStore().subscribe(() => void attach()),
      // A roster that could not go out before messaging started goes out once it has.
      subscribeXmtpUiState(() => void sync()),
      startOutboxFlusher(),
    ]
    return () => stops.forEach((stop) => stop())
  }, [tokenAddress])

  return null
}
