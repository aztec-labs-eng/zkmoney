/**
 * The account's split bills. The chain holds each as a link record under a key the master secret
 * derives from the split's index, so a new device reads them back by counting up from 0. This Store
 * keeps the newest version of each that this device saved or found. Each share is also an outgoing
 * request in the Requests Store, which reads whether it was paid.
 */
import type { AztecNode } from "@aztec-labs/aztec.js/node"
import { WalletError } from "@obsidion/core/errors"
import {
  findLinkPayloads,
  latestLinkRecord,
  LinkKind,
  type LinkKey,
  type LinkLocatorClasses,
} from "@obsidion/sdk"
import { decodeSplit, type Split, type SplitShare } from "../core/split/splitCodec"
import type { Database, Write } from "./database"
import { persistentStore, type RecordSet } from "./persistentStore"
import type { PaymentRequest, Requests, StoredRequest } from "./requests"
import type { ReadonlyStore } from "./store"

export interface SplitRecord extends Split {
  /** Which of the account's splits it is, counting from 0: its key's index. */
  index: number
  /** The record's version on chain: each publish counts one up from the newest the device knew. */
  version: number
  /** The Operation publishing this version; absent on a version read back from the chain. */
  operationId?: string
}

export type SplitEvent =
  | ({ type: "saved"; index: number; version: number; operationId: string } & Split)
  | ({ type: "found"; index: number; version: number } & Split)

/** Only a newer version replaces a split, so a late read of the chain never undoes a change. */
export function splitTransition(
  current: SplitRecord | undefined,
  event: SplitEvent,
): SplitRecord | undefined {
  if (current && event.version <= current.version) return undefined
  const { type: _type, ...record } = event
  return record
}

export interface Splits {
  readonly ready: Promise<void>
  readonly view: ReadonlyStore<RecordSet<SplitRecord>>
  /** Resolves true when the event changed the split. */
  apply(event: SplitEvent, w?: Write): Promise<boolean>
}

export function createSplits({ db }: { db: Database }): Splits {
  const store = persistentStore<SplitRecord>(db, {
    prefix: "acct/splits",
    version: 1,
    id: (record) => String(record.index),
    load: "all",
  })
  return {
    ready: store.ready,
    view: store.view,
    apply: async (event, w) =>
      (await store.apply(String(event.index), (current) => splitTransition(current, event), w)) !==
      undefined,
  }
}

/** The index the account's next split takes: one past the highest this device holds. */
export function nextSplitIndex(records: readonly Pick<SplitRecord, "index">[]): number {
  return records.reduce((next, r) => Math.max(next, r.index + 1), 0)
}

/** The split with share `share` marked paid outside zk.money. */
export function withSharePaidOutside(split: Split, share: number): Split {
  if (!split.shares[share]) throw new WalletError("unknown", `the split has no share ${share}`)
  return {
    ...split,
    shares: split.shares.map((s, i) => (i === share ? { ...s, paidOutside: true } : s)),
  }
}

/**
 * How a share stands: paid in zk.money or outside it, still owed, owed but its payer says they paid
 * another way, or no longer asked for.
 */
export type ShareStatus =
  | "paid"
  | "paidOutside"
  | "waiting"
  | "toConfirm"
  | "declined"
  | "cancelled"

export interface SplitShareView extends SplitShare {
  /** Its place in the split. */
  share: number
  /** The request it goes by; absent until the Requests Store loads it. */
  request?: PaymentRequest
  status: ShareStatus
}

export interface SplitView {
  split: SplitRecord
  shares: SplitShareView[]
  /** What the shares add up to, in base units; the requester's own part is not owed. */
  owedAtomic: bigint
  /** What of it is paid back, in zk.money or outside it. */
  paidAtomic: bigint
  /** How many shares are paid back; a declined or cancelled one is not. */
  paidCount: number
  /** How many shares their payer says they paid another way, for the requester to confirm. */
  toConfirmCount: number
  /** No share is still owed or to confirm. */
  done: boolean
}

function shareStatus(share: SplitShare, request: PaymentRequest | undefined): ShareStatus {
  if (request?.status === "fulfilled") return request.paidOutside ? "paidOutside" : "paid"
  if (share.paidOutside) return "paidOutside"
  if (request?.status === "declined" || request?.status === "cancelled") return request.status
  return request?.claimedPaid ? "toConfirm" : "waiting"
}

/** A split with each share's status read from its request. */
export function splitView(split: SplitRecord, requests: readonly PaymentRequest[]): SplitView {
  const shares = split.shares.map((share, i): SplitShareView => {
    const request = requests.find((r) => r.split?.index === split.index && r.split.share === i)
    return { ...share, share: i, request, status: shareStatus(share, request) }
  })
  const sum = (list: readonly SplitShareView[]) =>
    list.reduce((total, s) => total + s.amountAtomic, 0n)
  const paid = shares.filter((s) => s.status === "paid" || s.status === "paidOutside")
  return {
    split,
    shares,
    owedAtomic: sum(shares),
    paidAtomic: sum(paid),
    paidCount: paid.length,
    toConfirmCount: shares.filter((s) => s.status === "toConfirm").length,
    done: shares.every((s) => s.status !== "waiting" && s.status !== "toConfirm"),
  }
}

export interface FoundSplit extends Split {
  version: number
}

/** The newest complete version of the split under `seed`, or null while none is published. */
export async function readSplit(
  node: Pick<AztecNode, "getPrivateLogsByTags">,
  locator: LinkLocatorClasses,
  seed: Uint8Array,
): Promise<FoundSplit | null> {
  const record = latestLinkRecord(await findLinkPayloads(node, locator, LinkKind.Split, seed))
  if (!record) return null
  try {
    return { version: record.version, ...decodeSplit(record.bytes) }
  } catch (e) {
    throw new WalletError("unknown", `split v${record.version} unreadable: ${String(e)}`)
  }
}

/** Indexes read past the last split found before the scan stops: a publish that failed leaves a gap. */
export const SPLIT_SCAN_GAP = 3

/** How long a split stays worth reading again each session: another device may mark a share paid. */
export const SPLIT_REREAD_MS = 30 * 86_400_000

export interface SplitRebuildDeps {
  db: Database
  /** The newest version on chain of the split under a seed: `readSplit` through the node. */
  read: (seed: Uint8Array) => Promise<FoundSplit | null>
  keyAt: (index: number) => LinkKey
  splits: Pick<Splits, "ready" | "view" | "apply">
  requests: Pick<Requests, "addIfAbsent" | "markPaidOutside">
  /** The requests a split's shares go by. */
  shareRows: (split: SplitRecord, key: LinkKey) => StoredRequest[]
  now: () => number
}

/** Takes a version of split `index` into the Stores: the split and its share requests commit together. */
async function takeSplit(deps: SplitRebuildDeps, index: number, found: FoundSplit) {
  const record: SplitRecord = { index, ...found }
  const rows = deps.shareRows(record, deps.keyAt(index))
  await deps.db.write(async (w) => {
    await deps.splits.apply({ type: "found", ...record }, w)
    for (const row of rows) await deps.requests.addIfAbsent(row, w)
  })
  for (const row of rows) if (row.paidOutside) await deps.requests.markPaidOutside(row.id)
}

/**
 * Reads the account's splits from the chain into the Stores. Recent ones this device holds are read
 * again, for a share another device marked paid; then every index past the highest, for the splits
 * a new device has never seen or another device made. Resolves the index the next split takes.
 */
export async function rebuildSplits(deps: SplitRebuildDeps): Promise<number> {
  await deps.splits.ready
  const held = deps.splits.view.get().records
  const since = deps.now() - SPLIT_REREAD_MS
  for (const split of held) {
    if (split.createdAt < since) continue
    const found = await deps.read(deps.keyAt(split.index).seed)
    if (found && found.version > split.version) await takeSplit(deps, split.index, found)
  }
  let next = nextSplitIndex(held)
  for (let index = next, missed = 0; missed < SPLIT_SCAN_GAP; index++) {
    const found = await deps.read(deps.keyAt(index).seed)
    if (!found) {
      missed++
      continue
    }
    missed = 0
    next = index + 1
    await takeSplit(deps, index, found)
  }
  return next
}
