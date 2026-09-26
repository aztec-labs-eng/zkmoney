/**
 * Live processing reasons for the deposits waiting for a sweep. Each deposit is read against its own portal (from its
 * implementation's `PORTAL()`), through the shared capacity store for that bucket, so a pending deposit and the
 * funding screen see the same observation. The observer only reads: it never writes a deposit record, never starts a
 * recovery and never sends a transaction.
 *
 * It also remembers, per deposit, the last confirmed reason a manual sweep cannot land (`SipaSweepBlocker`), and keeps
 * it until a later read shows it is gone. The memory lives for the session.
 */
import type { Address } from "viem"
import { SOURCE_OPERATION_CAP, type OperationCapFact, type SipaPortalTerms } from "@obsidion/sdk"
import {
  isUnfundedSipaDeposit,
  type SIPADepositRecord,
  type SIPADepositStore,
} from "../core/services/deposits/SIPADepositStore"
import {
  isAwaitingSweep,
  nextSipaSweepBlocker,
  type SipaProcessingReason,
  type SipaProcessingState,
  type SipaSweepBlocker,
} from "../core/services/deposits/sipaProcessing"
import { evaluateCapacityEligibility } from "./portalCapacityEligibility"
import {
  portalCapacityKey,
  portalCapacityKeyId,
  type PortalCapacityKey,
  type PortalCapacityState,
  type PortalCapacityStore,
} from "./portalCapacityStore"
import { sipaProcessingReason, sipaRequiredCredit } from "./sipaProcessingReason"

/** How long a failed terms read waits before another pass may try again. `retry` does not wait. */
const TERMS_RETRY_MS = 15_000

export interface SipaProcessingObserverOptions {
  deposits: Pick<SIPADepositStore, "get" | "list" | "onListChanged">
  /** The one shared store for a capacity bucket. */
  capacity: (key: PortalCapacityKey) => PortalCapacityStore
  /** Usually `(implementation) => readSipaPortalTerms(client, implementation)` on the configured L1 client. */
  readTerms: (implementation: Address) => Promise<SipaPortalTerms>
  /** The configured L1 chain. A deposit recorded on another chain has no portal here. */
  l1ChainId: number
  operationCap?: OperationCapFact
  now?: () => number
}

/** What a capacity read of one deposit needs from its record. */
export type SipaSweepSubject = Pick<
  SIPADepositRecord,
  | "sipaAddress"
  | "l1ChainId"
  | "origin"
  | "phase"
  | "amount"
  | "sweepTxHash"
  | "inboxIndex"
  | "netAmount"
  | "tokenAddress"
  | "tokenDecimals"
  | "intent"
  | "registrationFee"
>

/**
 * The capacity bucket a recorded deposit is processed against: its own portal's key. `pending` while the portal is
 * being looked up. `unknown` otherwise: `retryable` after a failed lookup, which `retry` repeats for any recorded
 * deposit; not for a record with no origin or on another L1 chain, whose identity no retry can find. Subscribers hear
 * when a lookup settles.
 */
export type SipaCapacityKey =
  | { status: "known"; key: PortalCapacityKey }
  | { status: "pending" }
  | { status: "unknown"; retryable: boolean }

export interface SipaProcessingObserver {
  /** Undefined for a deposit that is not waiting for a sweep. */
  stateFor(sipaAddress: string): SipaProcessingState | undefined
  /** The first subscriber starts the capacity reads for the pending deposits; the last one stops them. */
  subscribe(listener: () => void): () => void
  /** The key this observer reads the deposit's capacity with, from the same portal lookup. */
  capacityKeyFor(sipaAddress: string): SipaCapacityKey
  /**
   * For "Check again": a new portal lookup after a failed one, for any recorded deposit, and a new capacity read for one
   * waiting for its sweep. Never rejects.
   */
  retry(sipaAddress: string): Promise<SipaProcessingState | undefined>
  /**
   * Before a manual sweep: a read that starts after this call. `live` is the caller's own read of the deposit: it
   * stands in for a record the store lacks, and funds a stored record written before its funds were seen. A stored
   * origin and a record past that point stay as stored. Never rejects.
   */
  refreshForSweep(
    sipaAddress: string,
    live?: Omit<SipaSweepSubject, "sipaAddress">,
  ): Promise<SipaProcessingState | undefined>
}

type TermsEntry =
  | { status: "pending"; promise: Promise<void> }
  | { status: "ready"; terms: SipaPortalTerms }
  | { status: "failed"; at: number }

/** `failed`: the lookup failed and may succeed again. `unresolved`: no origin, or another L1 chain. */
type Portal =
  | { key: PortalCapacityKey; terms: SipaPortalTerms }
  | "pending"
  | "failed"
  | "unresolved"

export function createSipaProcessingObserver(
  options: SipaProcessingObserverOptions,
): SipaProcessingObserver {
  const now = options.now ?? Date.now
  const operationCap = options.operationCap ?? SOURCE_OPERATION_CAP
  const terms = new Map<string, TermsEntry>()
  const blockers = new Map<string, SipaSweepBlocker>()
  const listeners = new Set<() => void>()
  const buckets = new Map<string, () => void>()
  let stopDeposits: (() => void) | undefined
  let emitted = ""
  /** Bumped when a portal lookup settles, so a key change reaches subscribers even for a deposit with no reason. */
  let lookups = 0

  const loadTerms = (implementation: string): TermsEntry => {
    const promise = options.readTerms(implementation as Address).then(
      (value) => {
        terms.set(implementation, { status: "ready", terms: value })
        lookups += 1
      },
      () => {
        terms.set(implementation, { status: "failed", at: now() })
        lookups += 1
      },
    )
    const entry: TermsEntry = { status: "pending", promise }
    terms.set(implementation, entry)
    void promise.then(() => update())
    return entry
  }

  const termsFor = (implementation: string, force = false): TermsEntry => {
    const id = implementation.toLowerCase()
    const known = terms.get(id)
    if (!known) return loadTerms(id)
    if (known.status === "failed" && (force || now() - known.at >= TERMS_RETRY_MS)) {
      return loadTerms(id)
    }
    return known
  }

  const portalOf = (record: SipaSweepSubject): Portal => {
    if (record.l1ChainId !== options.l1ChainId || !record.origin) return "unresolved"
    const entry = termsFor(record.origin.implementation)
    if (entry.status === "pending") return "pending"
    if (entry.status === "failed") return "failed"
    const key = portalCapacityKey({
      chainId: options.l1ChainId,
      portal: entry.terms.portal,
      token: entry.terms.token,
    })
    return { key, terms: entry.terms }
  }

  const compute = (
    record: SipaSweepSubject,
  ): { state: SipaProcessingState; key?: PortalCapacityKey } | undefined => {
    const id = record.sipaAddress.toLowerCase()
    if (!isAwaitingSweep(record)) {
      // An unfunded record keeps what a sweep's live read confirmed.
      if (!isUnfundedSipaDeposit(record as SIPADepositRecord)) blockers.delete(id)
      return undefined
    }
    const portal = portalOf(record)
    let reason: SipaProcessingReason
    let key: PortalCapacityKey | undefined
    if (portal === "pending") reason = { kind: "checking" }
    else if (typeof portal === "string") reason = sipaProcessingReason(undefined, now())
    else {
      key = portal.key
      const store = options.capacity(key)
      const at = now()
      reason = sipaProcessingReason(
        evaluateCapacityEligibility({
          state: store.getState(),
          required: sipaRequiredCredit(record, portal.terms),
          operationCap,
          now: at,
          staleAfterMs: store.policy.staleAfterMs,
        }),
        at,
      )
    }
    const blocker = nextSipaSweepBlocker(blockers.get(id), reason)
    if (blocker) blockers.set(id, blocker)
    else blockers.delete(id)
    return { state: blocker ? { reason, blocker } : { reason }, key }
  }

  /** Recomputes every pending deposit, follows the buckets they need and tells subscribers about a change. */
  function update(notify = true) {
    const states: [string, SipaProcessingState][] = []
    const keys = new Map<string, PortalCapacityKey>()
    for (const record of options.deposits.list()) {
      const computed = compute(record)
      if (!computed) continue
      states.push([record.sipaAddress.toLowerCase(), computed.state])
      if (computed.key) keys.set(portalCapacityKeyId(computed.key), computed.key)
    }
    if (listeners.size === 0) return
    for (const [id, stop] of buckets) {
      if (keys.has(id)) continue
      stop()
      buckets.delete(id)
    }
    for (const [id, key] of keys) {
      if (!buckets.has(id))
        buckets.set(
          id,
          options.capacity(key).subscribe(() => update()),
        )
    }
    const serialized = JSON.stringify([lookups, states], (_, value) =>
      typeof value === "bigint" ? value.toString() : value,
    )
    if (serialized === emitted) return
    emitted = serialized
    if (notify) for (const listener of [...listeners]) listener()
  }

  const recordOf = (sipaAddress: string) => options.deposits.get(sipaAddress as Address)

  const subjectOf = (
    sipaAddress: string,
    live?: Omit<SipaSweepSubject, "sipaAddress">,
  ): SipaSweepSubject | undefined => {
    const stored = recordOf(sipaAddress)
    if (!live) return stored ?? undefined
    if (!stored) return { ...live, sipaAddress: sipaAddress as Address }
    if (!isUnfundedSipaDeposit(stored)) return stored
    return {
      ...stored,
      amount: live.amount,
      tokenAddress: live.tokenAddress ?? stored.tokenAddress,
      tokenDecimals: live.tokenDecimals ?? stored.tokenDecimals,
      intent: stored.intent ?? live.intent,
      registrationFee: stored.registrationFee ?? live.registrationFee,
      origin: stored.origin ?? live.origin,
    }
  }

  /** Waits for the deposit's portal, then runs `read` on its store. */
  const reread = async (
    sipaAddress: string,
    read: (store: PortalCapacityStore) => Promise<PortalCapacityState>,
    live?: Omit<SipaSweepSubject, "sipaAddress">,
  ): Promise<SipaProcessingState | undefined> => {
    const record = subjectOf(sipaAddress, live)
    if (!record) return undefined
    // The portal lookup serves the key of any recorded deposit, so a failed one is repeated first.
    if (record.origin && record.l1ChainId === options.l1ChainId) {
      const entry = termsFor(record.origin.implementation, true)
      if (entry.status === "pending") await entry.promise
      const portal = portalOf(record)
      if (typeof portal === "object" && isAwaitingSweep(record)) {
        await read(options.capacity(portal.key))
      }
    }
    update()
    const current = subjectOf(sipaAddress, live)
    return current && compute(current)?.state
  }

  function stateFor(sipaAddress: string): SipaProcessingState | undefined {
    const record = recordOf(sipaAddress)
    return record ? compute(record)?.state : undefined
  }

  return {
    stateFor,
    capacityKeyFor(sipaAddress) {
      const record = recordOf(sipaAddress)
      const portal = record ? portalOf(record) : "unresolved"
      if (typeof portal === "object") return { status: "known", key: portal.key }
      if (portal === "pending") return { status: "pending" }
      return { status: "unknown", retryable: portal === "failed" }
    },
    subscribe(listener) {
      listeners.add(listener)
      if (listeners.size === 1) {
        stopDeposits = options.deposits.onListChanged(() => update())
        update(false)
      }
      return () => {
        if (!listeners.delete(listener) || listeners.size > 0) return
        stopDeposits?.()
        stopDeposits = undefined
        for (const stop of buckets.values()) stop()
        buckets.clear()
        emitted = ""
      }
    },
    retry: (sipaAddress) => reread(sipaAddress, (store) => store.retry()),
    refreshForSweep: (sipaAddress, live) =>
      reread(sipaAddress, (store) => store.refreshForSubmit(), live),
  }
}
