/**
 * SIPADepositStore — storage for oxide SIPA deposit tracking, the only
 * deposit store since the legacy stealth stack was removed.
 *
 * Each deposit is its own entry. The base entry — keyed by the counterfactual
 * SIPA address — carries the SIPA's first deposit plus all per-address state
 * (derived crypto fields, scan cursor, claim dedup); every later sweep on a
 * re-used SIPA gets a sibling entry keyed `<sipa>#<inboxIndex>` via
 * `upsertDeposit`. In the primary third-party flow the base entry is created
 * at `broadcast` — note discovery is the recipient's first observable signal
 * (`resolved`/`funded` are reachable only in the self-initiated flow where
 * this device is also the sender; the receive screen is a passive share
 * surface, not a phase renderer).
 *
 * Singleton + IStorageAdapter pattern over the RecordStorage kernel.
 */

import type { IStorageAdapter } from "../../storages/adapter"
import type { Address, Hash } from "viem"
import { RecordStorage } from "../bridge/RecordStorage"
import { getActiveNetworkId } from "../../activeNetworkId"

export type SIPADepositPhase =
  | "resolved" // self-initiated flow only: the name was resolved to a SIPA address
  | "funding" // self-initiated flow only: the sender's L1 transfer is broadcast, awaiting receipt
  | "funded" // self-initiated flow only: the sender's L1 transfer landed
  | "broadcast" // the resolver's SIPANote was discovered (primary-flow creation phase)
  | "sweeping" // a relayer is deploying the SIPA + sweeping into the pool
  | "pendingClaim" // Sweep log read; waiting for the L1→L2 message to settle
  | "claimed" // store_deposit succeeded — balance-visible. Terminal.
  | "failed" // Terminal.
  | "recoverable" // sweep cannot proceed (e.g. sub-fee funding) — recoverERC20 is the exit
  | "recovered" // recoverERC20 completed. Terminal.

export interface SIPADepositRecord {
  /** Counterfactual SIPA address (the base entry's key, lowercased on store). */
  sipaAddress: Address
  /**
   * Storage key of a per-deposit sibling entry (`<sipa>#<inboxIndex>`) — the
   * unique row identity for UI surfaces. Absent on base entries, whose
   * identity is `sipaAddress` alone.
   */
  entryId?: string
  /** The recipient's L2 account — the feed's group identity for SIPA deposits. */
  recipientL2Address: string
  /**
   * The note's message_secret (Fr hex). Everything else re-derives from it;
   * persisting it lets a claim resume across restarts. Device-local like the
   * rest of the store; it is half the recovery key (the other half is the
   * user's stealth scalar, which is never persisted).
   */
  messageSecret: string
  /** Derived recipient hash (Fr hex) the SIPA is bound to. */
  recipientHash: string
  /** Derived recovery address (the recoverERC20 signer identity). */
  recoveryAddress: string
  /** L1 chain the SIPA lives on. */
  l1ChainId: number
  /** L2 network the record was created on (rollup L1 address). Unset only pre-boot. */
  networkId?: string
  /** Decimal display amount (gross before the sweep, net once known). */
  amount: string
  /** Token ticker for display ("BOLD"). */
  tokenSymbol: string
  /** Current phase. */
  phase: SIPADepositPhase
  /** ms epoch when the record was created. */
  startTime: number
  /** ms epoch when the record reached a terminal phase. */
  endTime?: number
  /** Incremented on each reorg demote; stale forward writes carry an older epoch. */
  reorgEpoch?: number
  /** The resolved name (self-initiated flow), e.g. "alice.oxidestaging.eth". */
  resolvedName?: string
  /** L1 token address of the funding transfer. */
  tokenAddress?: Address
  /** Sweep log values — the claim inputs. Strings for JSON-safe bigints. */
  inboxIndex?: string
  /**
   * Inbox indexes already claimed off this SIPA. A re-used/topped-up SIPA is
   * re-swept (never re-broadcast), so later `Sweep` events surface only via
   * the known-SIPA scan and each claims independently — this is its dedup.
   */
  claimedInboxIndexes?: string[]
  /** Net amount forwarded to the portal (gross − fee), raw token units. */
  netAmount?: string
  /** Protocol deposit fee at funding time, raw token units. Stamped alongside the gross `amount`. */
  fee?: string
  /** L1 deploy-and-sweep tx hash. */
  sweepTxHash?: Hash
  /** L2 claim (store_deposit consumer) tx hash, once one exists. */
  claimTxHash?: string
  /** L1 recoverERC20/recoverETH tx hash. */
  recoveryTxHash?: Hash
  /** Error message when phase === "failed". */
  error?: string
  /**
   * L1 block height through which this SIPA's `Sweep` logs have been read (decimal
   * string, JSON-safe bigint). The next sync resumes just below it rather than
   * re-walking the whole look-back.
   */
  lastScannedBlock?: string
  /** ms epoch of the last `Sweep` scan — the slow lane's cadence check. */
  lastScanAt?: number
  /**
   * On-chain funding attribution, read from the token's `Transfer(to = sipa)`
   * logs by the sync loop. The token-level sender — the truth when it differs
   * from the connected-session `walletAddress` (user paid from another wallet).
   * Per-address, not per-deposit (a `Transfer` carries no inbox index, so
   * pairing transfers to sweeps is unreliable); sibling entries inherit it.
   */
  fundingTxHash?: Hash
  fundingFromAddress?: Address
  /**
   * Sender-wallet display identity: the connected wallet on self-initiated
   * deposits, backfilled from `fundingFromAddress` on third-party ones once
   * the funding transfer is observed.
   */
  walletName?: string
  walletAddress?: string
  walletProvider?: string
  walletImageUrl?: string
}

const KEY_SIPA_DEPOSITS = "@obsidion/sipa-deposits/records"

type UpdatedListener = (record: SIPADepositRecord) => void
type ListChangedListener = (records: SIPADepositRecord[]) => void

/**
 * Phases with nothing left to observe: the deposit is credited (`claimed`),
 * abandoned (`failed`), or pulled back out on L1 (`recovered`). Stamps
 * `endTime`, and tells the sync loop this SIPA needs no per-tick log scan.
 */
const SETTLED_PHASES: ReadonlySet<SIPADepositPhase> = new Set(["claimed", "failed", "recovered"])

export function isSettledSipaPhase(phase: SIPADepositPhase): boolean {
  return SETTLED_PHASES.has(phase)
}

/** The unique row identity of any deposit entry: the sibling key, or the SIPA address for base entries. */
export function sipaDepositEntryId(record: Pick<SIPADepositRecord, "sipaAddress" | "entryId">): string {
  return record.entryId ?? record.sipaAddress
}

/** Per-deposit fields that must NOT be inherited when a sibling entry is seeded from its base. */
const PER_DEPOSIT_FIELDS = [
  "inboxIndex",
  "claimedInboxIndexes",
  "netAmount",
  "amount",
  "sweepTxHash",
  "claimTxHash",
  "recoveryTxHash",
  "error",
  "endTime",
  "reorgEpoch",
  "lastScannedBlock",
  "lastScanAt",
] as const

export class SIPADepositStore {
  private static instance: SIPADepositStore | null = null
  private store: RecordStorage<SIPADepositRecord>

  private constructor(storage: IStorageAdapter) {
    this.store = new RecordStorage<SIPADepositRecord>({
      storage,
      storageKey: KEY_SIPA_DEPOSITS,
      keyOf: (r) => r.entryId ?? r.sipaAddress.toLowerCase(),
      sortBy: (r) => r.startTime,
      label: "SIPADepositStore",
    })
  }

  static get(storage?: IStorageAdapter): SIPADepositStore {
    if (!SIPADepositStore.instance) {
      if (!storage) {
        throw new Error("First call to SIPADepositStore.get() requires a storage adapter")
      }
      SIPADepositStore.instance = new SIPADepositStore(storage)
    }
    return SIPADepositStore.instance
  }

  async load(): Promise<void> {
    return this.store.load()
  }

  get(sipaAddress: Address): SIPADepositRecord | null {
    return this.store.getByKey(sipaAddress.toLowerCase())
  }

  list(): SIPADepositRecord[] {
    return this.store.list()
  }

  /**
   * Insert or merge a record. Partial updates are shallow-merged onto the
   * existing record; sets endTime automatically when transitioning into a
   * terminal phase.
   */
  async upsert(
    sipaAddress: Address,
    patch: Partial<SIPADepositRecord> & Pick<SIPADepositRecord, "phase">,
    fallback?: Omit<SIPADepositRecord, "sipaAddress" | "phase">,
  ): Promise<SIPADepositRecord> {
    await this.store.load()

    const key = sipaAddress.toLowerCase()
    const existing = this.store.getByKey(key)

    let next: SIPADepositRecord
    if (existing) {
      // Reorg-epoch guard: a demoted record (epoch > 0) ignores forward writes
      // that don't carry the matching epoch.
      const epoch = existing.reorgEpoch ?? 0
      if (epoch > 0 && (patch.reorgEpoch ?? 0) !== epoch) return existing
      next = { ...existing, ...patch, sipaAddress }
    } else {
      if (!fallback) {
        throw new Error(
          `SIPADepositStore.upsert: no existing record for ${sipaAddress} and no fallback supplied`,
        )
      }
      next = { ...fallback, ...patch, sipaAddress }
      next.networkId ??= getActiveNetworkId()
    }

    if (SETTLED_PHASES.has(next.phase) && !next.endTime) {
      next.endTime = Date.now()
    }

    return this.store.setRecord(key, next)
  }

  /**
   * Upsert the entry for one sweep — each deposit is its own entry. The base
   * entry carries the SIPA's first deposit (delegated to `upsert` while it is
   * unbound or owns `inboxIndex`); every later sweep gets a sibling entry
   * keyed `<sipa>#<inboxIndex>`, seeded from the base minus its per-deposit
   * and scan fields so identity/attribution ride along.
   */
  async upsertDeposit(
    sipaAddress: Address,
    inboxIndex: string,
    patch: Partial<SIPADepositRecord> & Pick<SIPADepositRecord, "phase" | "amount">,
  ): Promise<SIPADepositRecord> {
    await this.store.load()
    const baseKey = sipaAddress.toLowerCase()
    const base = this.store.getByKey(baseKey)
    if (!base) {
      throw new Error(`SIPADepositStore.upsertDeposit: no base record for ${sipaAddress}`)
    }
    if (base.inboxIndex === undefined || base.inboxIndex === inboxIndex) {
      // Thread the base's epoch so a re-claim after a reorg demote isn't fenced as stale.
      return this.upsert(sipaAddress, { reorgEpoch: base.reorgEpoch, ...patch, inboxIndex })
    }

    const key = `${baseKey}#${inboxIndex}`
    const existing = this.store.getByKey(key)
    let next: SIPADepositRecord
    if (existing) {
      next = { ...existing, ...patch, sipaAddress, inboxIndex, entryId: key }
    } else {
      const seed: Partial<SIPADepositRecord> = { ...base }
      for (const field of PER_DEPOSIT_FIELDS) delete seed[field]
      next = {
        ...seed,
        ...patch,
        sipaAddress,
        inboxIndex,
        entryId: key,
        startTime: Date.now(),
      } as SIPADepositRecord
    }
    if (SETTLED_PHASES.has(next.phase) && !next.endTime) {
      next.endTime = Date.now()
    }
    return this.store.setRecord(key, next)
  }

  /**
   * Reorg demote. Only `claimed` is demotable — it is the sole phase advanced
   * by an L2 tx (the store_unclaimed_deposit claim); every other phase is
   * L1-derived (funding/funded/sweeping/pendingClaim/recoverable/recovered) or
   * has no upstream (broadcast) and refuses (returned unchanged). Clears
   * `endTime`, bumps `reorgEpoch`, keeps `claimTxHash` as the re-check anchor.
   * Takes the entry's row identity (`sipaDepositEntryId`) so sibling entries
   * demote too; a demoted sibling's index is also dropped from the BASE
   * entry's dedup set, since that is what the rescan consults. Returns null
   * when no record exists.
   */
  async demote(entryKey: string, toPhase: SIPADepositPhase): Promise<SIPADepositRecord | null> {
    await this.store.load()
    const key = entryKey.toLowerCase()
    const existing = this.store.getByKey(key)
    if (!existing) return null
    if (existing.phase !== "claimed" || SETTLED_PHASES.has(toPhase)) return existing
    const next: SIPADepositRecord = {
      ...existing,
      phase: toPhase,
      endTime: undefined,
      reorgEpoch: (existing.reorgEpoch ?? 0) + 1,
      // The reorged-out claim must leave the dedup set so the next scan re-attempts it.
      claimedInboxIndexes: existing.claimedInboxIndexes?.filter((i) => i !== existing.inboxIndex),
    }
    const result = await this.store.setRecord(key, next)
    if (existing.entryId && existing.inboxIndex) {
      const base = this.store.getByKey(existing.sipaAddress.toLowerCase())
      if (base?.claimedInboxIndexes?.includes(existing.inboxIndex)) {
        await this.store.setRecord(existing.sipaAddress.toLowerCase(), {
          ...base,
          claimedInboxIndexes: base.claimedInboxIndexes.filter((i) => i !== existing.inboxIndex),
        })
      }
    }
    return result
  }

  async remove(sipaAddress: Address): Promise<void> {
    await this.store.removeByKey(sipaAddress.toLowerCase())
  }

  async clearAll(): Promise<void> {
    await this.store.clearAll()
  }

  onUpdated(listener: UpdatedListener): () => void {
    return this.store.onUpdated(listener)
  }

  onListChanged(listener: ListChangedListener): () => void {
    return this.store.onListChanged(listener)
  }
}
