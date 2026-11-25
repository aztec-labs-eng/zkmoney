import type { Address, Hex } from "viem"
import { WalletError } from "@obsidion/core/errors"
import type { DomainRecord } from "../operations/operationTransition"
import type { Database, Write } from "../store/database"
import { persistentStore, timeKey, type RecordSet } from "../store/persistentStore"
import type { ReadonlyStore } from "../store/store"

/**
 * A donation link this account made. Only this record holds the link's key, so it is saved before
 * the link is announced; the announce's operation holds how publishing went.
 */
export type DonationLinkRecord = DomainRecord<{
  /** The key's seed, hex: the link's id and its short URL's code. */
  seed: Hex
  /** The key's secret, hex: it signs the announce. */
  secretKey: Hex
  recipient: Address
  title: string
  terms?: string
  /** The operation that announces it, again under the same id on a retry. */
  operationId: string
  createdAt: number
  /** The announce's tx, saved with its operation's: the link reads as published once the operation goes. */
  txHash?: string
}>

export type DonationLinkEvent =
  | { type: "sent"; txHash: string }
  /** The chain turned down the announce `txHash`: the link can be announced again. */
  | { type: "dropped"; txHash: string }

/**
 * A link takes its announce's hash once: a later set, the same or another, changes nothing. Only
 * a drop of the hash it holds clears it.
 */
export function donationLinkTransition(
  link: DonationLinkRecord,
  event: DonationLinkEvent,
): DonationLinkRecord | undefined {
  switch (event.type) {
    case "sent":
      return link.txHash === undefined ? { ...link, txHash: event.txHash } : undefined
    case "dropped": {
      if (link.txHash !== event.txHash) return undefined
      const { txHash: _dropped, ...rest } = link
      return rest
    }
  }
}

/** The newest links the store holds in memory. */
const DONATION_LINKS_SHOWN = 100

export interface DonationLinks {
  readonly ready: Promise<void>
  /** Newest first. */
  readonly view: ReadonlyStore<RecordSet<DonationLinkRecord>>
  /** Resolves once committed. */
  add(link: DonationLinkRecord): Promise<void>
  /** Applies `event` through {@link donationLinkTransition}; resolves to the link as it then stands. */
  apply(seed: string, event: DonationLinkEvent, w?: Write): Promise<DonationLinkRecord | undefined>
}

export function createDonationLinks({ db }: { db: Database }): DonationLinks {
  const store = persistentStore<DonationLinkRecord, "created">(db, {
    prefix: "acct/donationLinks",
    version: 2,
    id: (link) => link.seed,
    // v1 lacks the optional `txHash`, so its records read as they are.
    migrate: async (from) => {
      if (from !== undefined && from !== 1) {
        throw new WalletError("invariant", `donationLinks: version ${from}`)
      }
    },
    indexes: { created: (link) => [timeKey(link.createdAt)] },
    load: { index: "created", window: DONATION_LINKS_SHOWN, reverse: true },
  })
  return {
    ready: store.ready,
    view: store.view,
    add: (link) => store.put(link),
    async apply(seed, event, w) {
      const next = await store.apply(seed, (link) => link && donationLinkTransition(link, event), w)
      return next ?? store.get(seed, w)
    },
  }
}
