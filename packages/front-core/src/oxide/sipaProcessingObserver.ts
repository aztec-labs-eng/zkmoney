import { bestEffort } from "@obsidion/core/errors"
import type { Address } from "viem"
import type { SipaPortalTerms } from "@obsidion/sdk"
import type { RecordSet } from "../engine/store/persistentStore"
import { isUnfundedSipaDeposit, type SipaDeposit } from "../engine/deposits/sipaDeposits"
import { liveStore } from "../engine/store/liveStore"
import type { QueryEntry } from "../engine/runtime/query"
import type { ReadonlyStore } from "../engine/store/store"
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
import { sipaRecordRoute, type SipaRecordRoute } from "./sipaRoute"

export interface SipaProcessingObserverOptions {
  deposits: ReadonlyStore<RecordSet<SipaDeposit>>
  capacity: (key: PortalCapacityKey) => PortalCapacityStore
  terms: (route: SipaRecordRoute, token: string | undefined) => QueryEntry<SipaPortalTerms>
  l1ChainId: number
  now: () => number
  seconds: ReadonlyStore<number>
}

export type SipaSweepSubject = Pick<
  SipaDeposit,
  | "sipaAddress"
  | "l1ChainId"
  | "origin"
  | "phase"
  | "amountAtomic"
  | "sweepTxHash"
  | "inboxIndex"
  | "netAmount"
  | "tokenAddress"
  | "tokenDecimals"
  | "intent"
  | "registrationFee"
>

export type SipaCapacityKey =
  | { status: "known"; key: PortalCapacityKey }
  | { status: "pending" }
  | { status: "unknown"; retryable: boolean }

export interface SipaProcessingObserver {
  readonly states: ReadonlyStore<ReadonlyMap<string, SipaProcessingState>>
  stateFor(sipaAddress: string): SipaProcessingState | undefined
  capacityKeyFor(sipaAddress: string): SipaCapacityKey
  retry(sipaAddress: string): Promise<SipaProcessingState | undefined>
  refreshForSweep(
    sipaAddress: string,
    live?: Omit<SipaSweepSubject, "sipaAddress">,
  ): Promise<SipaProcessingState | undefined>
}

type LiveFunding = Omit<SipaSweepSubject, "sipaAddress">

function beforeSweep(record: SipaDeposit): boolean {
  return (
    ["resolved", "funding", "funded", "broadcast", "sweeping"].includes(record.phase) &&
    !record.sweepTxHash &&
    !record.inboxIndex &&
    record.netAmount == null
  )
}

function holdsAtLeast(
  a: Pick<SipaSweepSubject, "amountAtomic" | "tokenAddress" | "tokenDecimals">,
  b: Pick<SipaSweepSubject, "amountAtomic" | "tokenAddress" | "tokenDecimals">,
): boolean {
  if (a.tokenDecimals === undefined || b.tokenDecimals === undefined) return false
  if (a.tokenAddress?.toLowerCase() !== b.tokenAddress?.toLowerCase()) return false
  return BigInt(a.amountAtomic) >= BigInt(b.amountAtomic)
}

function withLiveFunding(stored: SipaDeposit, live: LiveFunding): SipaSweepSubject {
  const read = {
    amountAtomic: live.amountAtomic,
    tokenAddress: live.tokenAddress ?? stored.tokenAddress,
    tokenDecimals: live.tokenDecimals ?? stored.tokenDecimals,
  }
  const funding = holdsAtLeast(stored, read)
    ? {
        amountAtomic: stored.amountAtomic,
        tokenAddress: stored.tokenAddress,
        tokenDecimals: stored.tokenDecimals,
      }
    : read
  return {
    ...stored,
    ...funding,
    phase: stored.phase === "resolved" || stored.phase === "funding" ? "funded" : stored.phase,
    intent: stored.intent ?? live.intent,
    registrationFee: stored.registrationFee ?? live.registrationFee,
    origin: stored.origin ?? live.origin,
  }
}

type Portal =
  | { key: PortalCapacityKey; terms: SipaPortalTerms }
  | "pending"
  | "failed"
  | "unresolved"

export function createSipaProcessingObserver(
  options: SipaProcessingObserverOptions,
): SipaProcessingObserver {
  const now = options.now
  const blockers = new Map<string, SipaSweepBlocker>()
  const liveFunding = new Map<string, LiveFunding>()
  let publish: ((states: ReadonlyMap<string, SipaProcessingState>) => void) | undefined
  const buckets = new Map<string, () => void>()
  const heard = new Map<QueryEntry<SipaPortalTerms>, () => void>()
  const clock = new Map<"seconds", () => void>()
  const reading = new Set<QueryEntry<SipaPortalTerms>>()
  let emitted = ""
  let lookups = 0

  const termsOf = (record: SipaSweepSubject) => {
    const route = record.l1ChainId === options.l1ChainId ? sipaRecordRoute(record) : undefined
    return route && options.terms(route, record.tokenAddress)
  }

  const looked = () => {
    lookups += 1
    update()
  }

  const lookUp = (entry: QueryEntry<SipaPortalTerms>) => {
    if (reading.has(entry)) return
    reading.add(entry)
    const settled = () => {
      reading.delete(entry)
      looked()
    }
    void entry.read().then(settled, settled)
  }

  const portalOf = (record: SipaSweepSubject): Portal => {
    const entry = termsOf(record)
    if (!entry) return "unresolved"
    const state = entry.get()
    if (state.status === "pending") {
      lookUp(entry)
      return "pending"
    }
    if (state.status === "failed") return "failed"
    const terms = state.value
    const key = portalCapacityKey({
      chainId: options.l1ChainId,
      portal: terms.portal,
      token: terms.token,
    })
    return { key, terms }
  }

  const compute = (
    record: SipaSweepSubject,
  ): { state: SipaProcessingState; key?: PortalCapacityKey } | undefined => {
    const id = record.sipaAddress.toLowerCase()
    if (!isAwaitingSweep(record)) {
      if (!isUnfundedSipaDeposit(record as SipaDeposit)) {
        blockers.delete(id)
        liveFunding.delete(id)
      }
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
      const held = blockers.get(id)
      reason = sipaProcessingReason(
        evaluateCapacityEligibility({
          state: store.state(at),
          required: sipaRequiredCredit(record, portal.terms),
          txAmountCap: portal.terms.txAmountCap,
          now: at,
          staleAfterMs: store.policy.staleAfterMs,
        }),
        held?.kind === "operation-cap" ? held.observedAt : at,
      )
    }
    const blocker = nextSipaSweepBlocker(blockers.get(id), reason)
    if (blocker) blockers.set(id, blocker)
    else blockers.delete(id)
    return { state: blocker ? { reason, blocker } : { reason }, key }
  }

  const follow = <K>(map: Map<K, () => void>, key: K, subscribe: () => () => void) => {
    if (map.has(key)) return
    map.set(key, () => {})
    map.set(key, subscribe())
  }

  function update() {
    const states: [string, SipaProcessingState][] = []
    const keys = new Map<string, PortalCapacityKey>()
    const entries = new Set<QueryEntry<SipaPortalTerms>>()
    for (const stored of options.deposits.get().records) {
      const record = subjectOf(stored.sipaAddress)
      if (!record) continue
      const computed = compute(record)
      if (!computed) continue
      states.push([record.sipaAddress.toLowerCase(), computed.state])
      if (computed.key) keys.set(portalCapacityKeyId(computed.key), computed.key)
      const entry = termsOf(record)
      if (entry) entries.add(entry)
    }
    if (!publish) return
    for (const [entry, stop] of heard) {
      if (entries.has(entry)) continue
      stop()
      heard.delete(entry)
    }
    for (const entry of entries) follow(heard, entry, () => entry.subscribe(looked))
    for (const [id, stop] of buckets) {
      if (keys.has(id)) continue
      stop()
      buckets.delete(id)
    }
    for (const [id, key] of keys)
      follow(buckets, id, () => options.capacity(key).reads.subscribe(update))
    if (buckets.size) follow(clock, "seconds", () => options.seconds.subscribe(update))
    else {
      clock.get("seconds")?.()
      clock.clear()
    }
    const serialized = JSON.stringify([lookups, states], (_, value) =>
      typeof value === "bigint" ? value.toString() : value,
    )
    if (serialized === emitted) return
    emitted = serialized
    publish(new Map(states))
  }

  const recordOf = (sipaAddress: string) => {
    const id = sipaAddress.toLowerCase()
    return options.deposits.get().records.find((r) => r.sipaAddress.toLowerCase() === id)
  }

  const subjectOf = (sipaAddress: string, standIn = false): SipaSweepSubject | undefined => {
    const stored = recordOf(sipaAddress)
    const live = liveFunding.get(sipaAddress.toLowerCase())
    if (!stored)
      return standIn && live ? { ...live, sipaAddress: sipaAddress as Address } : undefined
    return live && beforeSweep(stored) ? withLiveFunding(stored, live) : stored
  }

  const reread = async (
    sipaAddress: string,
    read: (store: PortalCapacityStore) => Promise<PortalCapacityState>,
    live?: LiveFunding,
  ): Promise<SipaProcessingState | undefined> => {
    if (live) {
      const id = sipaAddress.toLowerCase()
      const kept = liveFunding.get(id)
      if (!kept || !holdsAtLeast(kept, live)) liveFunding.set(id, live)
    }
    const record = subjectOf(sipaAddress, true)
    if (!record) return undefined
    const entry = termsOf(record)
    if (entry) {
      const before = entry.get()
      await bestEffort("unknown", entry.read())
      if (entry.get() !== before) lookups += 1
      const portal = portalOf(record)
      if (typeof portal === "object" && isAwaitingSweep(record)) {
        await read(options.capacity(portal.key))
      }
    }
    update()
    const current = subjectOf(sipaAddress, true)
    return current && compute(current)?.state
  }

  function stateFor(sipaAddress: string): SipaProcessingState | undefined {
    const record = subjectOf(sipaAddress)
    return record ? compute(record)?.state : undefined
  }

  return {
    states: liveStore<ReadonlyMap<string, SipaProcessingState>>(new Map(), {
      whileSubscribed(set) {
        publish = set
        const stopDeposits = options.deposits.subscribe(() => update())
        update()
        return () => {
          publish = undefined
          stopDeposits()
          for (const stop of buckets.values()) stop()
          buckets.clear()
          for (const stop of heard.values()) stop()
          heard.clear()
          clock.get("seconds")?.()
          clock.clear()
          emitted = ""
        }
      },
    }),
    stateFor,
    capacityKeyFor(sipaAddress) {
      const record = recordOf(sipaAddress)
      const portal = record ? portalOf(record) : "unresolved"
      if (typeof portal === "object") return { status: "known", key: portal.key }
      if (portal === "pending") return { status: "pending" }
      return { status: "unknown", retryable: portal === "failed" }
    },
    retry: (sipaAddress) => reread(sipaAddress, (store) => store.retry()),
    refreshForSweep: (sipaAddress, live) =>
      reread(sipaAddress, (store) => store.refreshForSubmit(), live),
  }
}
