import type { Address, Hex, PublicClient } from "viem"
import {
  OldVersionWithdrawalStorage,
  SWAP_STUCK_THRESHOLD_MS,
  type BroadcastTxState,
  type OldVersionWithdrawal,
  type PageChainCore,
  type RefundedMoves,
  type WalletPlatform,
} from "@obsidion/front-core/headless"
import { OxidePortalAbi } from "@obsidion/sdk"

type AccountStorage = WalletPlatform["storage"]["account"]

export interface OldVersionPage {
  chain: Pick<PageChainCore, "l1Client">
  platform: { storage: Pick<WalletPlatform["storage"], "account"> }
}

// eslint-disable-next-line no-restricted-syntax -- ZKM-1625
const stores = new WeakMap<AccountStorage, OldVersionWithdrawalStorage>()

export function getOldVersionWithdrawalStore(storage: AccountStorage): OldVersionWithdrawalStorage {
  let store = stores.get(storage)
  if (!store) stores.set(storage, (store = new OldVersionWithdrawalStorage(storage)))
  return store
}

export const withdrawalSent = (record: OldVersionWithdrawal) =>
  record.refunds.reduce((sum, refund) => (refund.dropped ? sum : sum + BigInt(refund.usd)), 0n)

export const pendingRefundIds = (records: readonly OldVersionWithdrawal[]) =>
  new Set(
    records.flatMap((r) =>
      r.refunds.filter((f) => !f.l1TxHash && !f.dropped).flatMap((f) => f.ids),
    ),
  )

// eslint-disable-next-line no-restricted-syntax -- ZKM-1625
let producing: string | undefined

export function setProducingOldVersionWithdrawal(id: string | undefined) {
  producing = id
}

export function oldVersionRefundOffer(record: OldVersionWithdrawal, now: number) {
  if (record.phase !== "sending" || record.id === producing) return undefined
  return record.refunds.find(
    (r) =>
      !r.l1TxHash && !r.dropped && now - (r.sentAt ?? record.startTime) >= SWAP_STUCK_THRESHOLD_MS,
  )
}

const LOG_RANGE = 10_000n

async function refundTx(client: PublicClient, portal: Address, ids: string[], fromBlock: bigint) {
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

type RefundedDeposits = NonNullable<OldVersionWithdrawal["refunds"][number]["deposits"]>

export async function settleOldVersionWithdrawal(
  page: OldVersionPage,
  moves: RefundedMoves,
  id: string,
  l2State?: (txHash: string) => Promise<BroadcastTxState>,
) {
  const records = getOldVersionWithdrawalStore(page.platform.storage.account)
  await records.load()
  const record = records.get(id)
  if (!record || record.phase !== "sending") return record
  const checked = new Map<
    string,
    Pick<OldVersionWithdrawal["refunds"][number], "l1TxHash" | "dropped">
  >()
  const ran: { deposits: RefundedDeposits; l1TxHash: Hex }[] = []
  await Promise.all(
    record.refunds.map(async (refund) => {
      if (refund.l1TxHash || refund.dropped) return
      const l1TxHash = await refundTx(
        page.chain.l1Client(),
        refund.portal as Address,
        refund.ids,
        BigInt(record.fromBlock),
      )
      if (l1TxHash) {
        checked.set(refund.l2TxHash, { l1TxHash })
        ran.push({ deposits: refund.deposits ?? [], l1TxHash })
      } else if ((await l2State?.(refund.l2TxHash)) === "dropped")
        checked.set(refund.l2TxHash, { dropped: true })
    }),
  )
  const next = await records.update(id, (latest) =>
    withPhase({
      ...latest,
      refunds: latest.refunds.map((refund) =>
        refund.l1TxHash ? refund : { ...refund, ...checked.get(refund.l2TxHash) },
      ),
    }),
  )
  for (const { deposits, l1TxHash } of ran)
    await moves.note(deposits, record.to as Address, l1TxHash)
  return next
}

function withPhase(record: OldVersionWithdrawal): OldVersionWithdrawal {
  const { refunds } = record
  const open = !record.allSent || refunds.some((refund) => !refund.l1TxHash && !refund.dropped)
  return {
    ...record,
    phase: open ? "sending" : refunds.some((refund) => refund.l1TxHash) ? "done" : "failed",
  }
}

export async function noteSelfRefunded(
  page: Pick<OldVersionPage, "platform">,
  moves: RefundedMoves,
  id: string,
  refund: OldVersionWithdrawal["refunds"][number],
  l1TxHash: Hex,
) {
  const records = getOldVersionWithdrawalStore(page.platform.storage.account)
  await records.load()
  const to = records.get(id)?.to as Address | undefined
  const next = await records.update(id, (latest) =>
    withPhase({
      ...latest,
      allSent: true,
      refunds: latest.refunds.map((r) =>
        r.l2TxHash === refund.l2TxHash ? { ...r, l1TxHash, dropped: undefined } : r,
      ),
    }),
  )
  if (to) await moves.note(refund.deposits ?? [], to, l1TxHash)
  return next
}
