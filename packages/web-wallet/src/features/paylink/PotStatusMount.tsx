/**
 * Reads every pot this wallet holds from the chain on a slow cadence and records the view, with each
 * member's computed share, so the bell learns of an add or a payout while the pot screen is closed.
 * On the way it sends this wallet's join attestation where it is missing; a pot that saves also gets
 * its read-only pass, which finds arrivals and claims what landed for this wallet. It never sends a
 * pot tx: payouts and refunds go out only from a member's tap. Payments pots made to this wallet
 * from outside them are claimed here too.
 */
import { useEffect } from "react"
import { tokenDecimalsForNetwork } from "@obsidion/core/constants"
import {
  PotSignatureStore,
  PotStatusStore,
  potStatusSnapshot,
  type PotStatusSnapshot,
} from "@obsidion/front-core"
import type { SplitLinkStatus } from "@obsidion/core/types"
import { getConfig } from "../../config/env"
import { webStorage } from "../../platform/storage/WebStorageAdapter"
import { accountLocalStorage } from "../../platform/storage/accountLocalStorage"
import { getSipaDepositGateway } from "../deposit/sipaGateway"
import { potBalanceOf } from "./potBalanceView"
import { knownPotContexts } from "./potRoster"
import { claimPotPaid, potPendingArrivals, potSaves, requestPotSavingsPass } from "./potSavingsSync"
import {
  decodeSplitFragment,
  executedPotProposals,
  splitLinkStatus,
  syncPotJoin,
  type SplitLinkDeps,
} from "./splitLink"
import { usePaylinkDeps } from "./usePaylinkDeps"

export const POT_STATUS_POLL_MS = 60_000

/**
 * The proposals this device knows that have run. Read again only when the pot ran something since
 * the last read, so a quiet pot costs no extra call.
 */
export async function potRanHashes(
  deps: SplitLinkDeps,
  pot: { potAddress: string; fragment: string },
  status: Pick<SplitLinkStatus, "approvedActions" | "settled">,
  seen: PotStatusSnapshot | null,
): Promise<string[] | undefined> {
  const quiet =
    seen?.ran && seen.approvedActions === status.approvedActions && seen.settled === status.settled
  if (quiet) return seen.ran
  const rows = await PotSignatureStore.get(webStorage)
    .list(pot.potAddress)
    .catch(() => null)
  if (!rows) return seen?.ran
  const hashes = [...new Set(rows.map((r) => r.proposalHash.toLowerCase()))]
  return executedPotProposals(deps, pot.fragment, hashes)
    .then((ran) => [...ran])
    .catch(() => seen?.ran)
}

export function PotStatusMount() {
  const deps = usePaylinkDeps()
  useEffect(() => {
    if (!deps || !getConfig().splitLinksEnabled) return
    let stopped = false
    const store = PotStatusStore.get(webStorage)
    const decimals = tokenDecimalsForNetwork(getConfig().network)
    const tick = async () => {
      void claimPotPaid(deps).catch((err) => console.warn("[pots] pot payment claim failed", err))
      for (const pot of await knownPotContexts(accountLocalStorage)) {
        if (stopped) return
        try {
          const seen = await store.get(pot.potAddress)
          const saves = potSaves(decodeSplitFragment(pot.fragment))
          // A pot that saves keeps its pass after it ends: payouts can land later.
          if (saves) void requestPotSavingsPass(deps, pot.fragment, pot.potAddress)
          if (seen?.settled && seen.pendingPayouts.length === 0) continue
          void syncPotJoin(deps, pot.fragment).catch(() => undefined)
          const { status } = await splitLinkStatus(deps, pot.fragment)
          const balance = potBalanceOf({
            status,
            fragment: pot.fragment,
            decimals,
            ...(saves
              ? { arrivals: potPendingArrivals(pot.potAddress) }
              : { records: getSipaDepositGateway().records() }),
          })
          const ran = await potRanHashes(deps, pot, status, seen)
          await store.put(
            pot.potAddress,
            potStatusSnapshot(pot, status, Date.now(), balance.perMember, ran),
          )
        } catch (err) {
          console.warn(`[pots] status read failed for ${pot.potAddress}`, err)
        }
      }
    }
    void tick()
    const timer = setInterval(() => void tick(), POT_STATUS_POLL_MS)
    return () => {
      stopped = true
      clearInterval(timer)
    }
  }, [deps])
  return null
}
