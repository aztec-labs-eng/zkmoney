import type { Failure } from "./errors"
import type { Database } from "./database"
import { loadRecords, persistentStore, type RecordSet } from "./persistentStore"
import { derived, type ReadonlyStore } from "./store"

const PREFIX = "acct/peerCashOuts"

/**
 * A Peer cash-out: a sale of USDC to buyers who pay `payee` in fiat. Its account is derived from
 * the master secret at `index`. The chain holds where its funds are; this keeps what it can't
 * give back.
 */
export interface PeerCashOut {
  index: number
  /** Its account, which the withdrawal pays. */
  address?: string
  platform: string
  currency: string
  /** The handle buyers pay. */
  payee: string
  /** USDC base units the user asked to sell. */
  amount: string
  createdAt: number
  relayRequestId?: string
  /** Set once the Peer order exists; from then on Peer's order holds its state. */
  depositId?: string
  failure?: Failure
}

export type PeerCashOutEvent =
  | { type: "bridged"; requestId?: string }
  | { type: "listed"; depositId: string }
  | { type: "failed"; failure: Failure }

/** A listed cash-out takes no more events: Peer's order holds its state. */
export function peerCashOutTransition(
  r: PeerCashOut,
  e: PeerCashOutEvent,
): PeerCashOut | undefined {
  if (r.depositId) return undefined
  if (e.type === "listed") return { ...r, depositId: e.depositId, failure: undefined }
  if (e.type === "bridged")
    return { ...r, relayRequestId: e.requestId ?? r.relayRequestId, failure: undefined }
  return { ...r, failure: e.failure }
}

export interface PeerCashOuts {
  readonly ready: Promise<void>
  readonly view: ReadonlyStore<RecordSet<PeerCashOut>>
  /** The cash-outs with no Peer order yet. */
  readonly unlisted: ReadonlyStore<readonly PeerCashOut[]>
  /** Saves a cash-out at the next free index, with that index's account; resolves once durable. */
  create(
    fields: Omit<PeerCashOut, "index" | "address" | "createdAt">,
    addressOf: (index: number) => Promise<string>,
  ): Promise<PeerCashOut>
  apply(index: number, event: PeerCashOutEvent): Promise<PeerCashOut | undefined>
  /**
   * Drops a cash-out whose withdrawal never went out. Its index can be taken again: the next steps
   * follow balances, so funds that reached the account anyway are sold with the next cash-out.
   */
  remove(index: number): Promise<void>
}

export function createPeerCashOuts({ db, now }: { db: Database; now: () => number }): PeerCashOuts {
  const store = persistentStore<PeerCashOut>(db, {
    prefix: PREFIX,
    version: 1,
    id: (r) => String(r.index),
    load: "all",
  })
  return {
    ready: store.ready,
    view: store.view,
    unlisted: derived([store.view], ({ records }) => records.filter((r) => !r.depositId)),
    async create(fields, addressOf) {
      const records = await loadRecords(store.view)
      const index = records.reduce((next, r) => Math.max(next, r.index + 1), 0)
      const record: PeerCashOut = {
        ...fields,
        index,
        address: await addressOf(index),
        createdAt: now(),
      }
      await store.put(record)
      return record
    },
    apply: (index, event) =>
      store.apply(String(index), (r) => (r ? peerCashOutTransition(r, event) : undefined)),
    remove: (index) => store.remove(String(index)),
  }
}
