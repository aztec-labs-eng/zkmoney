/**
 * The record of each "Withdraw to Ethereum" run from old versions. Activity and the bell show it,
 * pending until each refund ran on its old portal, its relay request expired or L2 dropped its
 * broadcast. A closed tab resumes the check in the wallet runtime.
 */
import type { Address, Block, Hex, PublicClient } from "viem"
import {
  OldVersionWithdrawalStorage,
  type BroadcastTxState,
  type OldVersionWithdrawal,
  type PageChainCore,
  type RefundedMoves,
  type WalletPlatform,
} from "@obsidion/front-core/headless"
import { migrationRelayExpired, OxidePortalAbi } from "@obsidion/sdk"

/** How long a refund may stay unseen on L1 before the user can send it themselves. */
const REFUND_STUCK_MS = 5 * 60 * 1000

type AccountStorage = WalletPlatform["storage"]["account"]

/** What the records read: the L1 the old portals ran their refunds on, and the account's storage. */
export interface OldVersionPage {
  chain: Pick<PageChainCore, "l1Client">
  platform: { storage: Pick<WalletPlatform["storage"], "account"> }
}

// eslint-disable-next-line no-restricted-syntax -- ZKM-1625
const stores = new WeakMap<AccountStorage, OldVersionWithdrawalStorage>()

/** The records kept in the account's `storage`: one store for each storage, which every reader shares. */
export function getOldVersionWithdrawalStore(storage: AccountStorage): OldVersionWithdrawalStorage {
  let store = stores.get(storage)
  if (!store) stores.set(storage, (store = new OldVersionWithdrawalStorage(storage)))
  return store
}

/** What a withdrawal sends, net of tips, in 18-decimal USD: every refund that is not dropped. */
export const withdrawalSent = (record: OldVersionWithdrawal) =>
  record.refunds.reduce((sum, refund) => (refund.dropped ? sum : sum + BigInt(refund.usd)), 0n)

/** The refund ids a sent, unfinished withdrawal holds, which no new refund may take. */
export const pendingRefundIds = (records: readonly OldVersionWithdrawal[]) =>
  new Set(
    records.flatMap((r) =>
      r.refunds.filter((f) => !f.l1TxHash && !f.dropped).flatMap((f) => f.ids),
    ),
  )

// The record a zk.money run in this tab is still sending.
// eslint-disable-next-line no-restricted-syntax -- ZKM-1625
let producing: string | undefined

export function setProducingOldVersionWithdrawal(id: string | undefined) {
  producing = id
}

/**
 * The refund the user may send themselves: the first one no relayer ran within
 * `REFUND_STUCK_MS`. A refund needs no L2 network proof, so its relayer runs it once its
 * broadcast lands.
 */
export function oldVersionRefundOffer(record: OldVersionWithdrawal, now: number) {
  if (record.phase !== "sending" || record.id === producing) return undefined
  return record.refunds.find(
    (r) => !r.l1TxHash && !r.dropped && now - (r.sentAt ?? record.startTime) >= REFUND_STUCK_MS,
  )
}

const LOG_RANGE = 10_000n

/** The portal's L1 transaction that ran a refund of `ids`, from `fromBlock` to `head`. */
async function refundTx(
  client: PublicClient,
  portal: Address,
  ids: string[],
  fromBlock: bigint,
  head: bigint,
) {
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

/**
 * Reads which refunds of `id` ran on L1, which relay requests ended unrun, and with `l2State` which
 * broadcasts L2 dropped, and saves them into the latest copy of the record. A refund found on L1
 * is run, whatever else holds. `head`: L1's latest block, for a caller that has just read it.
 * Resolves to the record as saved.
 */
export async function settleOldVersionWithdrawal(
  page: OldVersionPage,
  moves: RefundedMoves,
  id: string,
  l2State?: (txHash: string) => Promise<BroadcastTxState>,
  head?: Pick<Block, "timestamp"> & { number: bigint },
) {
  const records = getOldVersionWithdrawalStore(page.platform.storage.account)
  await records.load()
  const record = records.get(id)
  if (!record || record.phase !== "sending") return record
  const client = page.chain.l1Client()
  // Read before the logs: a request that ended by then ran, if at all, in a block the logs cover.
  const { number, timestamp } = head ?? (await client.getBlock())
  const now = Number(timestamp) * 1000
  const checked = new Map<
    string,
    Pick<OldVersionWithdrawal["refunds"][number], "l1TxHash" | "dropped">
  >()
  const ran: { deposits: RefundedDeposits; l1TxHash: Hex }[] = []
  await Promise.all(
    record.refunds.map(async (refund) => {
      if (refund.l1TxHash || refund.dropped) return
      const l1TxHash = await refundTx(
        client,
        refund.portal as Address,
        refund.ids,
        BigInt(record.fromBlock),
        number,
      )
      if (l1TxHash) {
        checked.set(refund.l2TxHash, { l1TxHash })
        ran.push({ deposits: refund.deposits ?? [], l1TxHash })
      } else if (
        (refund.relay && migrationRelayExpired(refund.relay, now)) ||
        (await l2State?.(refund.l2TxHash)) === "dropped"
      )
        checked.set(refund.l2TxHash, { dropped: true })
    }),
  )
  const next = await records.update(id, (latest) =>
    withPhase({
      ...latest,
      // A refund saved as run since the read stays run.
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

/**
 * Saves the refund the user sent themselves as run, whatever L2 made of its broadcast. No run sends
 * the record anymore, since the offer skips one that does, so no refund joins it after this.
 */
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
