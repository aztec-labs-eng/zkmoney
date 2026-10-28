/**
 * The last on-chain view of each pot this device holds, so the bell can tell what changed between
 * two reads: a contribution, the payout, the expiry. The pot screen and the background poll both
 * write; the producer diffs.
 */
import type { SplitLinkEnded, SplitLinkStatus } from "@obsidion/core/types"
import type { IStorageAdapter } from "./adapter"

export const POT_STATUS_STORAGE_PREFIX = "@obsidion/pot-status:"

export interface PotStatusSnapshot {
  fragment: string
  name?: string
  memberCount: number
  settled: boolean
  /** How the pot ended; absent on a snapshot taken before it was recorded. */
  ended?: SplitLinkEnded | null
  /** Seconds, decimal. */
  expiresAt: string
  /** Atomic units, decimal. */
  potTotal: string
  held: string
  /** Each slot's claim, in roster order; absent on a snapshot taken before it was recorded. */
  slots?: string[]
  /**
   * What each member has in the pot, counted or not (`potBalance`'s `perMember`), roster order. Set by
   * whoever read the adds; absent otherwise.
   */
  added?: string[]
  contributions: { memberIndex: number; amount: string }[]
  pendingPayouts: { memberIndex: number; amount: string }[]
  /** Approved actions run; absent on a snapshot taken before it was recorded. */
  approvedActions?: number
  /** Lowercase hashes of the proposals this device knows that have run; absent when not read. */
  ran?: string[]
  seenAt: number
}

export function potStatusSnapshot(
  pot: { fragment: string; name?: string },
  status: SplitLinkStatus,
  seenAt: number = Date.now(),
  added?: bigint[],
  ran?: Iterable<string>,
): PotStatusSnapshot {
  return {
    fragment: pot.fragment,
    ...(pot.name ? { name: pot.name } : {}),
    ...(added ? { added: added.map(String) } : {}),
    ...(ran ? { ran: [...new Set([...ran].map((h) => h.toLowerCase()))] } : {}),
    approvedActions: status.approvedActions,
    memberCount: status.memberCount,
    settled: status.settled,
    ended: status.ended,
    expiresAt: status.expiresAt.toString(),
    potTotal: status.potTotal.toString(),
    held: status.held.toString(),
    slots: status.slots.map(String),
    contributions: status.contributions.map((c) => ({
      memberIndex: c.memberIndex,
      amount: c.amount.toString(),
    })),
    pendingPayouts: status.pendingPayouts.map((p) => ({
      memberIndex: p.memberIndex,
      amount: p.amount.toString(),
    })),
    seenAt,
  }
}

/** A pot as it starts: nothing added, nothing run. The baseline for a pot this device just learned of. */
export function emptyPotStatusSnapshot(
  pot: { fragment: string; name?: string },
  memberCount: number,
  seenAt: number = Date.now(),
): PotStatusSnapshot {
  const zeros = Array.from({ length: memberCount }, () => "0")
  return {
    fragment: pot.fragment,
    ...(pot.name ? { name: pot.name } : {}),
    memberCount,
    settled: false,
    ended: null,
    expiresAt: "0",
    potTotal: "0",
    held: "0",
    slots: zeros,
    added: zeros,
    contributions: [],
    pendingPayouts: [],
    approvedActions: 0,
    ran: [],
    seenAt,
  }
}

/**
 * Only a run takes money out of a member's share. A lower read with no new run was taken between a
 * credit and its landing, so the earlier figure stands and the add it held is not announced twice.
 */
function keepAdded(previous: PotStatusSnapshot, read: PotStatusSnapshot): PotStatusSnapshot {
  const ran =
    read.settled !== previous.settled ||
    (read.approvedActions ?? 0) !== (previous.approvedActions ?? 0)
  if (ran || !previous.added || !read.added || previous.added.length !== read.added.length)
    return read
  const added = read.added.map((v, i) =>
    BigInt(v) < BigInt(previous.added![i]!) ? previous.added![i]! : v,
  )
  return { ...read, added }
}

export type PotStatusListener = (
  potAddress: string,
  previous: PotStatusSnapshot | null,
  next: PotStatusSnapshot,
) => void

export class PotStatusStore {
  private static instance: PotStatusStore | null = null

  static get(storage?: IStorageAdapter): PotStatusStore {
    if (!PotStatusStore.instance) {
      if (!storage) throw new Error("First call to get requires a storage adapter")
      PotStatusStore.instance = new PotStatusStore(storage)
    }
    return PotStatusStore.instance
  }

  static resetForTests(): void {
    PotStatusStore.instance = null
  }

  private listeners = new Set<PotStatusListener>()

  constructor(private storage: IStorageAdapter) {}

  private key(potAddress: string): string {
    return `${POT_STATUS_STORAGE_PREFIX}${potAddress.toLowerCase()}`
  }

  async get(potAddress: string): Promise<PotStatusSnapshot | null> {
    const raw = await this.storage.getItem(this.key(potAddress))
    if (!raw) return null
    try {
      return JSON.parse(raw) as PotStatusSnapshot
    } catch {
      return null
    }
  }

  /** Records a read and tells listeners what it replaced. */
  async put(potAddress: string, read: PotStatusSnapshot): Promise<void> {
    const previous = await this.get(potAddress)
    const next = previous ? keepAdded(previous, read) : read
    await this.storage.setItem(this.key(potAddress), JSON.stringify(next))
    for (const listener of this.listeners) listener(potAddress.toLowerCase(), previous, next)
  }

  /**
   * Records `snapshot` as the last read when the pot has none, telling no listener: the first real
   * read then diffs against it.
   */
  async seed(potAddress: string, snapshot: PotStatusSnapshot): Promise<boolean> {
    if (await this.storage.getItem(this.key(potAddress))) return false
    await this.storage.setItem(this.key(potAddress), JSON.stringify(snapshot))
    return true
  }

  subscribe(listener: PotStatusListener): () => void {
    this.listeners.add(listener)
    return () => this.listeners.delete(listener)
  }
}
