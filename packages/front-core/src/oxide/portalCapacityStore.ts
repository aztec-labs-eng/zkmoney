import type { Address } from "viem"
import {
  PortalCapacityUnsupportedError,
  type PortalCapacitySnapshot,
  type PortalCapacityUnsupportedReason,
} from "@obsidion/sdk"
import { diagnosticText, WalletError } from "../engine/errors"
import type { QueryEntry, QueryFactory, QueryState } from "../engine/runtime/query"
import { within } from "../engine/runtime/runtime"

export interface PortalCapacityKey {
  chainId: number
  portal: Address
  token: Address
}

const L1_ADDRESS = /^0x[0-9a-fA-F]{40}$/

export function portalCapacityKey(source: {
  chainId?: number | string
  portal?: string
  token?: string
}): PortalCapacityKey {
  const chainId =
    typeof source.chainId === "string" && /^\d+$/.test(source.chainId)
      ? Number(source.chainId)
      : source.chainId
  if (typeof chainId !== "number" || !Number.isSafeInteger(chainId) || chainId <= 0) {
    throw new WalletError(
      "config.invalid",
      `portal capacity key: invalid chainId ${JSON.stringify(source.chainId)}`,
    )
  }
  for (const field of ["portal", "token"] as const) {
    if (typeof source[field] !== "string" || !L1_ADDRESS.test(source[field])) {
      throw new WalletError(
        "config.invalid",
        `portal capacity key: invalid ${field} ${JSON.stringify(source[field])}`,
      )
    }
  }
  return {
    chainId,
    portal: source.portal!.toLowerCase() as Address,
    token: source.token!.toLowerCase() as Address,
  }
}

export function portalCapacityKeyId(key: PortalCapacityKey): string {
  return [key.chainId, key.portal.toLowerCase(), key.token.toLowerCase()].join("|")
}

export interface PortalCapacityPolicy {
  refreshMs: number
  staleAfterMs: number
  maxHeadAgeMs: number
  readTimeoutMs: number
  referenceMaxAgeMs: number
}

export const DEFAULT_PORTAL_CAPACITY_POLICY: PortalCapacityPolicy = Object.freeze({
  refreshMs: 15_000,
  staleAfterMs: 30_000,
  maxHeadAgeMs: 60_000,
  readTimeoutMs: 20_000,
  referenceMaxAgeMs: 15_000,
})

const MAX_TIMER_MS = 2 ** 31 - 1

function checkedPolicy(policy: PortalCapacityPolicy): PortalCapacityPolicy {
  for (const field of [
    "refreshMs",
    "staleAfterMs",
    "readTimeoutMs",
    "referenceMaxAgeMs",
  ] as const) {
    const value = policy[field]
    if (!Number.isSafeInteger(value) || value <= 0 || value > MAX_TIMER_MS) {
      throw new WalletError("config.invalid", `portal capacity policy: invalid ${field} ${value}`)
    }
  }
  if (Number.isNaN(policy.maxHeadAgeMs) || policy.maxHeadAgeMs < 0) {
    throw new WalletError(
      "config.invalid",
      `portal capacity policy: invalid maxHeadAgeMs ${policy.maxHeadAgeMs}`,
    )
  }
  return policy
}

export type CapacityUnsupportedReason = PortalCapacityUnsupportedReason | "portal-mismatch"

export interface HeadCheck {
  cause: "behind-reference" | "old" | "stalled" | "regressed"
  blockAgeMs: number
  referenceAgeMs?: number
}

export type PortalCapacityReference = () => Promise<{
  l1ChainId: number | bigint
  l1Timestamp: bigint | number | undefined
}>

export type PortalCapacityReferenceFailure = "failed" | "unsynced" | "invalid" | "chain-mismatch"

const unbounded = (reason: PortalCapacityReferenceFailure, detail: string, cause?: unknown) =>
  new WalletError("deposit.capacityUnbounded", detail, { cause, data: { reason } })

interface ReferenceTime {
  chainId: number
  seconds: bigint
}

const MAX_REFERENCE_SECONDS = BigInt(Math.floor(Number.MAX_SAFE_INTEGER / 1000))

function checkedReference(raw: unknown): ReferenceTime {
  const invalid = (detail: string) => unbounded("invalid", `reference L1 time: ${detail}`)
  if (typeof raw !== "object" || raw === null) throw invalid("not an object")
  const { l1ChainId, l1Timestamp } = raw as Record<string, unknown>
  const chainId =
    typeof l1ChainId === "bigint" && l1ChainId <= BigInt(Number.MAX_SAFE_INTEGER)
      ? Number(l1ChainId)
      : l1ChainId
  if (typeof chainId !== "number" || !Number.isSafeInteger(chainId) || chainId <= 0) {
    throw invalid(`invalid l1ChainId ${String(l1ChainId)}`)
  }
  if (l1Timestamp === undefined || l1Timestamp === null) {
    throw unbounded("unsynced", "reference L1 time: the follower has not synced L1 yet")
  }
  const seconds =
    typeof l1Timestamp === "bigint"
      ? l1Timestamp
      : typeof l1Timestamp === "number" && Number.isSafeInteger(l1Timestamp)
      ? BigInt(l1Timestamp)
      : undefined
  if (seconds === undefined || seconds < 0n || seconds > MAX_REFERENCE_SECONDS) {
    throw invalid(`not a whole number of seconds: ${String(l1Timestamp)}`)
  }
  return { chainId, seconds }
}

interface ReferenceSource {
  get(): Promise<ReferenceTime>
  expire(): void
}

function referenceSource(
  fetch: PortalCapacityReference,
  maxAgeMs: number,
  now: () => number,
): ReferenceSource {
  let shared: { startedAt: number; time: Promise<ReferenceTime> } | undefined
  return {
    get() {
      const startedAt = now()
      const age = shared ? startedAt - shared.startedAt : Infinity
      if (shared && age >= 0 && age < maxAgeMs) return shared.time
      const time = new Promise<unknown>((resolve) => resolve(fetch())).then(
        checkedReference,
        (error) => {
          throw unbounded("failed", "reference L1 time could not be read", error)
        },
      )
      const entry = { startedAt, time }
      shared = entry
      time.catch(() => {
        if (shared === entry) shared = undefined
      })
      return time
    },
    expire() {
      shared = undefined
    },
  }
}

interface Observation {
  snapshot: PortalCapacitySnapshot
  fetchedAt: number
}

export type CapacityRead =
  | ({ kind: "snapshot"; head?: HeadCheck } & Observation)
  | { kind: "unsupported"; reason: CapacityUnsupportedReason; detail: string }

export type PortalCapacityState =
  | { status: "loading"; key: PortalCapacityKey }
  | ({ status: "fresh"; key: PortalCapacityKey } & Observation)
  | ({ status: "stale"; key: PortalCapacityKey; reason: "age" } & Observation)
  | ({ status: "stale"; key: PortalCapacityKey; reason: "head"; head: HeadCheck } & Observation)
  | {
      status: "unavailable"
      key: PortalCapacityKey
      error: unknown
      lastSnapshot?: PortalCapacitySnapshot
      lastFetchedAt?: number
      lastWasFresh?: boolean
    }
  | {
      status: "unsupported"
      key: PortalCapacityKey
      reason: CapacityUnsupportedReason
      detail: string
    }

export interface PortalCapacityStoreOptions {
  read: (key: PortalCapacityKey) => Promise<PortalCapacitySnapshot>
  reference?: PortalCapacityReference
  policy?: Partial<PortalCapacityPolicy>
  now: () => number
  query: QueryFactory
}

export interface PortalCapacityStore {
  readonly key: PortalCapacityKey
  readonly policy: PortalCapacityPolicy
  readonly reads: QueryEntry<CapacityRead>
  state(now: number): PortalCapacityState
  retry(): Promise<PortalCapacityState>
  refreshForSubmit(): Promise<PortalCapacityState>
}

function capacityState(
  key: PortalCapacityKey,
  entry: QueryState<CapacityRead>,
  now: number,
  staleAfterMs: number,
): PortalCapacityState {
  if (entry.status === "pending") return { status: "loading", key }
  if (entry.status === "failed") return { status: "unavailable", key, error: entry.error }
  const read = entry.value
  if (entry.error !== undefined) {
    if (read.kind === "unsupported") return { status: "unavailable", key, error: entry.error }
    return {
      status: "unavailable",
      key,
      error: entry.error,
      lastSnapshot: read.snapshot,
      lastFetchedAt: read.fetchedAt,
      lastWasFresh: read.head === undefined,
    }
  }
  if (read.kind === "unsupported") {
    return { status: "unsupported", key, reason: read.reason, detail: read.detail }
  }
  const { snapshot, fetchedAt, head } = read
  if (head) return { status: "stale", key, reason: "head", head, snapshot, fetchedAt }
  if (now - fetchedAt >= staleAfterMs) {
    return { status: "stale", key, reason: "age", snapshot, fetchedAt }
  }
  return { status: "fresh", key, snapshot, fetchedAt }
}

export function createPortalCapacityStore(
  bucket: PortalCapacityKey,
  options: PortalCapacityStoreOptions,
): PortalCapacityStore {
  return createPortalCapacityRegistry(options).store(bucket)
}

export interface PortalCapacityRegistry {
  store(key: PortalCapacityKey): PortalCapacityStore
}

export function createPortalCapacityRegistry(
  options: PortalCapacityStoreOptions,
): PortalCapacityRegistry {
  const policy = checkedPolicy({ ...DEFAULT_PORTAL_CAPACITY_POLICY, ...options.policy })
  const { now } = options
  const source =
    options.reference && referenceSource(options.reference, policy.referenceMaxAgeMs, now)
  const accepted = new Map<string, Observation & { advancedAt: number }>()

  const mismatch = (key: PortalCapacityKey, snapshot: PortalCapacitySnapshot) => {
    const unsupported = (reason: CapacityUnsupportedReason, detail: string): CapacityRead => ({
      kind: "unsupported",
      reason,
      detail,
    })
    if (snapshot.chainId !== key.chainId) {
      return unsupported(
        "chain-mismatch",
        `RPC serves chain ${snapshot.chainId}, not ${key.chainId}`,
      )
    }
    if (snapshot.portal.toLowerCase() !== key.portal) {
      return unsupported("portal-mismatch", `read ${snapshot.portal}, not ${key.portal}`)
    }
    if (snapshot.token.toLowerCase() !== key.token) {
      return unsupported("token-mismatch", `portal settles in ${snapshot.token}, not ${key.token}`)
    }
    return undefined
  }

  const accept = (
    key: PortalCapacityKey,
    snapshot: PortalCapacitySnapshot,
    fetchedAt: number,
    reference: ReferenceTime | undefined,
  ): CapacityRead => {
    const refused = mismatch(key, snapshot)
    if (refused) return refused
    const blockMs = Number(snapshot.blockTimestamp) * 1000
    const blockAgeMs = now() - blockMs
    const ages =
      reference === undefined
        ? { blockAgeMs }
        : { blockAgeMs, referenceAgeMs: Number(reference.seconds) * 1000 - blockMs }
    const id = portalCapacityKeyId(key)
    const last = accepted.get(id)
    if (last && snapshot.blockNumber < last.snapshot.blockNumber) {
      const head: HeadCheck = { cause: "regressed", ...ages }
      return { kind: "snapshot", snapshot: last.snapshot, fetchedAt: last.fetchedAt, head }
    }
    const advancedAt =
      last && snapshot.blockNumber === last.snapshot.blockNumber ? last.advancedAt : fetchedAt
    accepted.set(id, { snapshot, fetchedAt, advancedAt })
    const cause =
      ages.referenceAgeMs !== undefined && ages.referenceAgeMs > policy.maxHeadAgeMs
        ? "behind-reference"
        : blockAgeMs > policy.maxHeadAgeMs
        ? "old"
        : fetchedAt - advancedAt > policy.maxHeadAgeMs
        ? "stalled"
        : undefined
    if (cause) return { kind: "snapshot", snapshot, fetchedAt, head: { cause, ...ages } }
    return { kind: "snapshot", snapshot, fetchedAt }
  }

  const referenceFor = (key: PortalCapacityKey): Promise<ReferenceTime> | undefined => {
    if (!source || policy.maxHeadAgeMs === Infinity) return undefined
    return source.get().then((time) => {
      if (time.chainId !== key.chainId) {
        throw unbounded(
          "chain-mismatch",
          `reference L1 time is for chain ${time.chainId}, not ${key.chainId}`,
        )
      }
      return time
    })
  }

  const read = async (key: PortalCapacityKey, signal: AbortSignal): Promise<CapacityRead> => {
    const fetchedAt = now()
    const reference = referenceFor(key)
    const observed: Promise<[PortalCapacitySnapshot, ReferenceTime | undefined]> = reference
      ? reference.then(async (time) => [await options.read(key), time])
      : new Promise<PortalCapacitySnapshot>((resolve) => resolve(options.read(key))).then(
          (snapshot) => [snapshot, undefined],
        )
    try {
      const [snapshot, time] = await within(observed, "capacity read", {
        ms: policy.readTimeoutMs,
        signal,
      })
      return accept(key, snapshot, fetchedAt, time)
    } catch (error) {
      if (!(error instanceof PortalCapacityUnsupportedError)) throw error
      return { kind: "unsupported", reason: error.reason, detail: diagnosticText(error) }
    }
  }

  const reads = options.query<[PortalCapacityKey], CapacityRead>("portalCapacity", {
    load: read,
    poll: policy.refreshMs,
  })

  const storeFor = (key: PortalCapacityKey): PortalCapacityStore => {
    const entry = reads(key)
    let shown: { from: QueryState<CapacityRead>; state: PortalCapacityState } | undefined
    const state = (at: number) => {
      const from = entry.get()
      const next = capacityState(key, from, at, policy.staleAfterMs)
      if (shown?.from !== from || shown.state.status !== next.status) shown = { from, state: next }
      return shown.state
    }
    const reread = async () => {
      source?.expire()
      entry.refresh()
      await Promise.allSettled([entry.read()])
      return state(now())
    }
    return { key, policy, reads: entry, state, retry: reread, refreshForSubmit: reread }
  }

  const stores = new Map<string, PortalCapacityStore>()
  return {
    store(bucket) {
      const key = portalCapacityKey(bucket)
      const id = portalCapacityKeyId(key)
      let store = stores.get(id)
      if (!store) {
        store = storeFor(key)
        stores.set(id, store)
      }
      return store
    },
  }
}
