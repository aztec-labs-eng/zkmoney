import type { PaylinkService } from "@obsidion/sdk"
import type { PaylinkTransaction } from "../../../types"
import { stampedOn } from "../../../types/networkStamp"
import type { Transfers } from "../../../engine/transfers/transfers"
import {
  FUNDING_STATUS,
  operationIndex,
  refundRuns,
  withOperation,
} from "../../../engine/operations/operations"
import type { Operations } from "../../../engine/operations/operations"
import type { Paylinks } from "../../../engine/paylinks/paylinks"
import type { PaylinkRecord } from "../../../engine/paylinks/paylinkTransition"
import { loadRecords } from "../../../engine/store/persistentStore"
import { refundParamsFromRow } from "./refundParamsFromRow"
import { bestEffort, WalletError } from "../../../engine/errors"

export type SpendCheckInput = Pick<PaylinkTransaction, "txHash" | "paylink" | "fallbackSecret">

export type CheckSpent = (links: readonly SpendCheckInput[]) => Promise<Map<string, boolean>>

export interface LinkSweepDeps {
  now: () => number
  checkSpent: CheckSpent
  links: Pick<Paylinks, "view" | "apply">
  operations: Pick<Operations, "view">
  transfers: Pick<Transfers, "byHash">
}

const isCandidate = (link: PaylinkRecord, ops: LinkSweepDeps["operations"]) =>
  !link.isClaimed &&
  !link.isRefunded &&
  !link.isMigrated &&
  !link.refundTxHash &&
  !!link.paylink &&
  !!link.fallbackSecret &&
  !!link.txHash &&
  !refundRuns(ops, link.id)

const isClaimedCandidate = (link: PaylinkRecord, networkId: string) =>
  link.isClaimed === true &&
  !link.isRefunded &&
  !link.isMigrated &&
  !!link.paylink &&
  !!link.fallbackSecret &&
  !!link.txHash &&
  stampedOn(link, networkId)

export async function markPaylinkMigrated(
  txHash: string,
  links: Pick<Paylinks, "byHash" | "apply">,
): Promise<boolean> {
  const link = await links.byHash(txHash)
  return !!link && !!(await links.apply(link.id, { type: "migrated" }))
}

export async function sweepLinks(
  deps: LinkSweepDeps,
  networkId: string,
  signal?: AbortSignal,
): Promise<void> {
  const [links, ops] = await Promise.all([
    loadRecords(deps.links.view),
    loadRecords(deps.operations.view).then(operationIndex),
  ])
  for (const link of links) {
    const { refundTxHash } = link
    if (!refundTxHash || link.isRefunded || link.isMigrated) continue
    const { op, funding } = withOperation({ txHash: refundTxHash }, ops)
    const status = op
      ? FUNDING_STATUS[funding]
      : (await deps.transfers.byHash(refundTxHash))?.status
    if (!status || status === "pending") continue
    if (signal?.aborted) return
    await deps.links.apply(
      link.id,
      status === "success"
        ? { type: "refunded", refundTxHash }
        : { type: "refundDropped", refundTxHash },
    )
  }
  const candidates = links.filter((link) => isCandidate(link, deps.operations))
  const claimed = links.filter((link) => isClaimedCandidate(link, networkId))
  if (candidates.length === 0 && claimed.length === 0) return
  const epochs = new Map([...candidates, ...claimed].map((l) => [l.id, l.reorgEpoch ?? 0]))
  const spent = await deps.checkSpent([...candidates, ...claimed] as SpendCheckInput[])
  for (const link of candidates) {
    if (signal?.aborted) return
    if (spent.get(link.txHash!) !== true) continue
    await deps.links.apply(link.id, {
      type: "claimed",
      at: deps.now(),
      epoch: epochs.get(link.id),
      refundInFlight: refundRuns(deps.operations, link.id),
      by: "chain",
    })
  }
  for (const link of claimed) {
    if (signal?.aborted) return
    if (spent.get(link.txHash!) !== false) continue
    await deps.links.apply(link.id, { type: "unclaimed", epoch: epochs.get(link.id) })
  }
}

export function checkSpentViaPaylinkService(
  paylinkService: Pick<PaylinkService, "isPaylinkClaimed">,
): CheckSpent {
  return async (links) => {
    const result = new Map<string, boolean>()
    for (const link of links) {
      const params = await refundParamsFromRow(link)
      if (!params) continue
      const claimed = await bestEffort(
        "paylink.statusUnread",
        paylinkService.isPaylinkClaimed(params).catch((error: unknown) => {
          throw new WalletError("paylink.statusUnread", link.txHash, { cause: error })
        }),
      )
      if (claimed !== undefined) result.set(link.txHash, claimed)
    }
    return result
  }
}
