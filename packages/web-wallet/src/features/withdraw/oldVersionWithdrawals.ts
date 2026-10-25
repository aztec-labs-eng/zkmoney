/**
 * The record of each "Withdraw to Ethereum" run from old versions. Activity and the bell show it,
 * pending until the old portals ran every refund. A closed tab resumes the check wherever Activity
 * renders.
 */
import { useEffect, useMemo } from "react"
import { OxidePortalAbi } from "@oxide/l1-contracts"
import type { Address, Hex } from "viem"
import {
  AppNotificationStore,
  OldVersionWithdrawalStorage,
  useCachedRecords,
  type OldVersionWithdrawal,
} from "@obsidion/front-core"
import { getConfig } from "../../config/env"
import { l1PublicClient } from "../../config/oxideTuple"
import { webStorage } from "../../platform/storage/WebStorageAdapter"
import { shortL1Addr, usdAtomicFloor } from "../../ui/format"

let store: OldVersionWithdrawalStorage | undefined

export function getOldVersionWithdrawalStore(): OldVersionWithdrawalStorage {
  return (store ??= new OldVersionWithdrawalStorage(webStorage))
}

/** What a withdrawal sends, net of tips, in 18-decimal USD. */
export const withdrawalSent = (record: OldVersionWithdrawal) =>
  record.refunds.reduce((sum, refund) => sum + BigInt(refund.usd), 0n)

/** The refund ids a sent, unfinished withdrawal holds, which no new refund may take. */
export const pendingRefundIds = (records: readonly OldVersionWithdrawal[]) =>
  new Set(records.flatMap((r) => r.refunds.filter((f) => !f.l1TxHash).flatMap((f) => f.ids)))

/** The bell's entry for `record`: pending while it sends, then done. */
export async function notifyOldVersionWithdrawal(record: OldVersionWithdrawal) {
  const notifications = AppNotificationStore.get(webStorage)
  await notifications.load()
  const done = record.phase === "done"
  await notifications.upsert({
    id: `old-version-withdrawal:${record.id}`,
    sourceId: record.id,
    producer: "withdraw",
    domain: "transaction",
    title: done ? "Withdrawn to Ethereum" : "Withdrawing to Ethereum",
    description: `${usdAtomicFloor(withdrawalSent(record))} to ${shortL1Addr(record.to)}`,
    timestampMs: done ? Date.now() : record.startTime,
    systemIcon: done ? "checkmark.circle.fill" : "arrow.up.right",
    severity: done ? "success" : "info",
    pending: !done,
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

/** Reads which refunds of `id` ran on L1 and saves them. Resolves to the record as saved. */
export async function settleOldVersionWithdrawal(id: string) {
  const records = getOldVersionWithdrawalStore()
  await records.load()
  const record = records.get(id)
  if (!record || record.phase === "done") return record
  const refunds = await Promise.all(
    record.refunds.map(async (refund) => {
      if (refund.l1TxHash) return refund
      const l1TxHash = await refundTx(
        refund.portal as Address,
        refund.ids,
        BigInt(record.fromBlock),
      )
      return l1TxHash ? { ...refund, l1TxHash } : refund
    }),
  )
  const next: OldVersionWithdrawal = {
    ...record,
    refunds,
    phase: refunds.every((refund) => refund.l1TxHash) ? "done" : "sending",
  }
  await records.put(next)
  if (next.phase === "done") await notifyOldVersionWithdrawal(next)
  return next
}

const POLL_MS = 15_000

/** The records, newest first. While one is sending, it checks L1 for its refunds. */
export function useOldVersionWithdrawals() {
  const { records, hydrated } = useCachedRecords(useMemo(getOldVersionWithdrawalStore, []))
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
          settleOldVersionWithdrawal(id).catch((e) =>
            console.warn("[withdraw] old-version refund check failed", e),
          ),
        )
    check()
    const timer = setInterval(check, POLL_MS)
    return () => clearInterval(timer)
  }, [sending])
  return { records, hydrated }
}
