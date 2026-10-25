/**
 * The record of each "Withdraw to Ethereum" run from old versions. Activity and the bell show it,
 * pending until the old portals ran every refund or L2 dropped its broadcast. A closed tab resumes
 * the check wherever Activity renders.
 */
import { useEffect, useMemo } from "react"
import { OxidePortalAbi } from "@oxide/l1-contracts"
import type { Address, Hex } from "viem"
import {
  AppNotificationStore,
  OldVersionWithdrawalStorage,
  useAztecContext,
  useCachedRecords,
  type BroadcastTxState,
  type OldVersionWithdrawal,
} from "@obsidion/front-core"
import { broadcastState } from "../broadcasts/broadcastState"
import { getConfig } from "../../config/env"
import { l1PublicClient } from "../../config/oxideTuple"
import { webStorage } from "../../platform/storage/WebStorageAdapter"
import { shortL1Addr, usdAtomicFloor } from "../../ui/format"
import { noteRefundedSavingsMoves } from "../savings/savingsMoveStore"

let store: OldVersionWithdrawalStorage | undefined

export function getOldVersionWithdrawalStore(): OldVersionWithdrawalStorage {
  return (store ??= new OldVersionWithdrawalStorage(webStorage))
}

/** What a withdrawal sends, net of tips, in 18-decimal USD: every refund L2 did not drop. */
export const withdrawalSent = (record: OldVersionWithdrawal) =>
  record.refunds.reduce((sum, refund) => (refund.dropped ? sum : sum + BigInt(refund.usd)), 0n)

/** The refund ids a sent, unfinished withdrawal holds, which no new refund may take. */
export const pendingRefundIds = (records: readonly OldVersionWithdrawal[]) =>
  new Set(
    records.flatMap((r) =>
      r.refunds.filter((f) => !f.l1TxHash && !f.dropped).flatMap((f) => f.ids),
    ),
  )

const BELL = {
  sending: { title: "Withdrawing to Ethereum", icon: "arrow.up.right", severity: "info" },
  done: { title: "Withdrawn to Ethereum", icon: "checkmark.circle.fill", severity: "success" },
  failed: { title: "Withdrawal didn't go through", icon: "xmark.circle.fill", severity: "error" },
} as const

/** The bell's entry for `record`: pending while it sends, then done or failed. */
export async function notifyOldVersionWithdrawal(record: OldVersionWithdrawal) {
  const notifications = AppNotificationStore.get(webStorage)
  await notifications.load()
  const bell = BELL[record.phase]
  await notifications.upsert({
    id: `old-version-withdrawal:${record.id}`,
    sourceId: record.id,
    producer: "withdraw",
    domain: "transaction",
    title: bell.title,
    description:
      record.phase === "failed"
        ? "Nothing moved. You can withdraw again."
        : `${usdAtomicFloor(withdrawalSent(record))} to ${shortL1Addr(record.to)}`,
    timestampMs: record.phase === "sending" ? record.startTime : Date.now(),
    systemIcon: bell.icon,
    severity: bell.severity,
    pending: record.phase === "sending",
    target: { type: "withdraw.oldVersion", id: record.id },
  })
}

const LOG_RANGE = 10_000n

/** The portal's L1 transaction that ran a refund of `ids`, from `fromBlock` on. */
async function refundTx(portal: Address, ids: string[], fromBlock: bigint) {
  const client = l1PublicClient(getConfig())
  const head = await client.getBlockNumber()
  for (let start = fromBlock; start <= head; start += LOG_RANGE) {
    const end = start + LOG_RANGE - 1n < head ? start + LOG_RANGE - 1n : head
    const logs = await client.getContractEvents({
      address: portal,
      abi: OxidePortalAbi,
      eventName: "WithdrawalOrRefund",
      args: { nullifier: ids as Hex[] },
      fromBlock: start,
      toBlock: end,
    })
    const hash = logs[0]?.transactionHash
    if (hash) return hash
  }
  return undefined
}

/**
 * Reads which refunds of `id` ran on L1, and with `l2State` which broadcasts L2 dropped, and saves
 * them into the latest copy of the record. Resolves to the record as saved.
 */
export async function settleOldVersionWithdrawal(
  id: string,
  l2State?: (txHash: string) => Promise<BroadcastTxState>,
) {
  const records = getOldVersionWithdrawalStore()
  await records.load()
  const record = records.get(id)
  if (!record || record.phase !== "sending") return record
  const checked = new Map<
    string,
    Pick<OldVersionWithdrawal["refunds"][number], "l1TxHash" | "dropped">
  >()
  await Promise.all(
    record.refunds.map(async (refund) => {
      if (refund.l1TxHash || refund.dropped) return
      const l1TxHash = await refundTx(
        refund.portal as Address,
        refund.ids,
        BigInt(record.fromBlock),
      )
      if (l1TxHash) {
        checked.set(refund.l2TxHash, { l1TxHash })
        await noteRefundedSavingsMoves(refund.leafIndexes ?? [], record.to as Address, l1TxHash)
      } else if ((await l2State?.(refund.l2TxHash)) === "dropped")
        checked.set(refund.l2TxHash, { dropped: true })
    }),
  )
  const next = await records.update(id, (latest) => {
    const refunds = latest.refunds.map((refund) => ({ ...refund, ...checked.get(refund.l2TxHash) }))
    const open = !latest.allSent || refunds.some((refund) => !refund.l1TxHash && !refund.dropped)
    return {
      ...latest,
      refunds,
      phase: open ? "sending" : refunds.some((refund) => refund.l1TxHash) ? "done" : "failed",
    }
  })
  if (next && next.phase !== "sending") await notifyOldVersionWithdrawal(next)
  return next
}

const POLL_MS = 15_000

/** The records, newest first. While one is sending, it checks L1 for its refunds. */
export function useOldVersionWithdrawals() {
  const { records, hydrated } = useCachedRecords(useMemo(getOldVersionWithdrawalStore, []))
  const { obsidionWallet } = useAztecContext()
  const sending = records
    .filter((r) => r.phase === "sending")
    .map((r) => r.id)
    .join(",")
  useEffect(() => {
    if (!sending) return
    const check = () =>
      sending
        .split(",")
        .forEach((id) =>
          settleOldVersionWithdrawal(
            id,
            obsidionWallet ? (hash) => broadcastState(obsidionWallet, hash) : undefined,
          ).catch((e) => console.warn("[withdraw] old-version refund check failed", e)),
        )
    check()
    const timer = setInterval(check, POLL_MS)
    return () => clearInterval(timer)
  }, [sending, obsidionWallet])
  return { records, hydrated }
}
