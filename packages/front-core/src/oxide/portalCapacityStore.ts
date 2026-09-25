/**
 * Shared, self-refreshing portal capacity reads. One store per deployment key, so every screen that shows capacity
 * for a deployment sees the same observation and sends one request. A key names one deployment; a network or
 * deployment change selects another store, which starts empty.
 */
import type { OxideEnvTuple } from "@obsidion/core/types"
import {
  PortalCapacityUnsupportedError,
  type PortalCapacitySnapshot,
  type PortalCapacityUnsupportedReason,
} from "@obsidion/sdk"

export interface PortalCapacityKey {
  chainId: number
  portal: string
  /** The settlement token the manifest names for this portal. */
  token: string
  /** The manifest entry's label and deployedAt. */
  deployment: string
}

export function portalCapacityKey(
  tuple: Pick<OxideEnvTuple, "chainId" | "portal" | "token" | "version" | "deployedAt">,
): PortalCapacityKey {
  return {
    chainId: Number(tuple.chainId),
    portal: tuple.portal,
    token: tuple.token,
    deployment: `${tuple.version}@${tuple.deployedAt}`,
  }
}

export function portalCapacityKeyId(key: PortalCapacityKey): string {
  return [key.chainId, key.portal.toLowerCase(), key.token.toLowerCase(), key.deployment].join("|")
}

/** Proposed product defaults, not protocol rules. */
export interface PortalCapacityPolicy {
  /** Poll interval while a subscriber is mounted and the page is visible. */
  refreshMs: number
  /** Age after which a fetched snapshot is no longer current. */
  staleAfterMs: number
  /**
   * Largest allowed gap between fetch time and the read block's timestamp. A larger gap means the RPC serves an old
   * head. `Infinity` turns the check off, for a local chain that mines only on demand.
   */
  maxHeadAgeMs: number
}

export const DEFAULT_PORTAL_CAPACITY_POLICY: PortalCapacityPolicy = Object.freeze({
  refreshMs: 15_000,
  staleAfterMs: 30_000,
  maxHeadAgeMs: 60_000,
})

export type CapacityUnsupportedReason =
  | PortalCapacityUnsupportedReason
  | "chain-mismatch"
  | "portal-mismatch"

export type PortalCapacityState =
  | { status: "loading"; key: PortalCapacityKey }
  | {
      status: "fresh"
      key: PortalCapacityKey
      snapshot: PortalCapacitySnapshot
      /** Epoch ms. */
      fetchedAt: number
    }
  | {
      status: "stale"
      key: PortalCapacityKey
      snapshot: PortalCapacitySnapshot
      fetchedAt: number
      /** `age`: fetched too long ago. `head`: the RPC served an old or regressed block. */
      reason: "age" | "head"
    }
  | {
      status: "unavailable"
      key: PortalCapacityKey
      error: unknown
      failedAt: number
      /** The last accepted snapshot. It is not current. */
      lastSnapshot?: PortalCapacitySnapshot
      lastFetchedAt?: number
    }
  | {
      status: "unsupported"
      key: PortalCapacityKey
      reason: CapacityUnsupportedReason
      detail: string
    }

/** Page visibility and focus, injected so tests and non-browser fronts can drive them. */
export interface VisibilitySource {
  isVisible(): boolean
  /** Calls `listener` when the page becomes visible or gains focus. Returns the unsubscribe. */
  onResume(listener: () => void): () => void
}

export function browserVisibility(): VisibilitySource {
  if (typeof document === "undefined") return { isVisible: () => true, onResume: () => () => {} }
  return {
    isVisible: () => document.visibilityState !== "hidden",
    onResume: (listener) => {
      const onVisibility = () => {
        if (document.visibilityState === "visible") listener()
      }
      document.addEventListener("visibilitychange", onVisibility)
      window.addEventListener("focus", listener)
      return () => {
        document.removeEventListener("visibilitychange", onVisibility)
        window.removeEventListener("focus", listener)
      }
    },
  }
}

export interface PortalCapacityStoreOptions {
  read: (key: PortalCapacityKey) => Promise<PortalCapacitySnapshot>
  policy?: Partial<PortalCapacityPolicy>
  now?: () => number
  visibility?: VisibilitySource
}

export interface PortalCapacityStore {
  readonly key: PortalCapacityKey
  readonly policy: PortalCapacityPolicy
  /** Stable between changes, so it can back `useSyncExternalStore`. */
  getState(): PortalCapacityState
  /** The first subscriber starts polling; the last one stops it. */
  subscribe(listener: () => void): () => void
  /** Reads now, or joins the read already running. Resolves to the resulting state; never rejects. */
  refresh(): Promise<PortalCapacityState>
  /**
   * Starts a new read after this call and resolves to the state that read, or a later one, produced. It never
   * returns a cached result and never rejects: a failed read resolves to `unavailable`.
   */
  refreshForSubmit(): Promise<PortalCapacityState>
}

export function createPortalCapacityStore(
  key: PortalCapacityKey,
  options: PortalCapacityStoreOptions,
): PortalCapacityStore {
  const policy = { ...DEFAULT_PORTAL_CAPACITY_POLICY, ...options.policy }
  const now = options.now ?? Date.now
  const visibility = options.visibility ?? browserVisibility()
  const listeners = new Set<() => void>()
  let state: PortalCapacityState = { status: "loading", key }
  let accepted: { snapshot: PortalCapacitySnapshot; fetchedAt: number } | undefined
  let started = 0
  let applied = 0
  let running: Promise<PortalCapacityState> | undefined
  let staleTimer: ReturnType<typeof setTimeout> | undefined
  let pollTimer: ReturnType<typeof setInterval> | undefined
  let stopResume: (() => void) | undefined

  const set = (next: PortalCapacityState) => {
    state = next
    for (const listener of [...listeners]) listener()
  }

  const expireLater = (fetchedAt: number) => {
    clearTimeout(staleTimer)
    staleTimer = setTimeout(expire, Math.max(0, fetchedAt + policy.staleAfterMs - now()))
  }

  function expire() {
    if (state.status === "fresh" && now() - state.fetchedAt >= policy.staleAfterMs) {
      set({ ...state, status: "stale", reason: "age" })
    }
  }

  const mismatch = (snapshot: PortalCapacitySnapshot): PortalCapacityState | undefined => {
    const unsupported = (reason: CapacityUnsupportedReason, detail: string) =>
      ({ status: "unsupported", key, reason, detail } as const)
    if (snapshot.chainId !== key.chainId) {
      return unsupported(
        "chain-mismatch",
        `RPC serves chain ${snapshot.chainId}, not ${key.chainId}`,
      )
    }
    if (snapshot.portal.toLowerCase() !== key.portal.toLowerCase()) {
      return unsupported("portal-mismatch", `read ${snapshot.portal}, not ${key.portal}`)
    }
    if (snapshot.token.toLowerCase() !== key.token.toLowerCase()) {
      return unsupported("token-mismatch", `portal settles in ${snapshot.token}, not ${key.token}`)
    }
    return undefined
  }

  const accept = (snapshot: PortalCapacitySnapshot, fetchedAt: number) => {
    const refused = mismatch(snapshot)
    if (refused) return set(refused)
    // A load-balanced RPC can answer from a replica behind a block already seen; that answer is not current.
    if (accepted && snapshot.blockNumber < accepted.snapshot.blockNumber) {
      return set({ status: "stale", key, ...accepted, reason: "head" })
    }
    accepted = { snapshot, fetchedAt }
    if (fetchedAt - Number(snapshot.blockTimestamp) * 1000 > policy.maxHeadAgeMs) {
      return set({ status: "stale", key, snapshot, fetchedAt, reason: "head" })
    }
    set({ status: "fresh", key, snapshot, fetchedAt })
    expireLater(fetchedAt)
  }

  const fail = (error: unknown) => {
    if (error instanceof PortalCapacityUnsupportedError) {
      return set({ status: "unsupported", key, reason: error.reason, detail: error.message })
    }
    set({
      status: "unavailable",
      key,
      error,
      failedAt: now(),
      lastSnapshot: accepted?.snapshot,
      lastFetchedAt: accepted?.fetchedAt,
    })
  }

  const read = (): Promise<PortalCapacityState> => {
    const seq = ++started
    // A result applies only if no read started later has applied already.
    const settle = (apply: () => void) => {
      if (seq > applied) {
        applied = seq
        apply()
      }
      return state
    }
    // The executor turns a synchronous throw from `read` into a rejection.
    const request = new Promise<PortalCapacitySnapshot>((resolve) =>
      resolve(options.read(key)),
    ).then(
      (snapshot) => settle(() => accept(snapshot, now())),
      (error) => settle(() => fail(error)),
    )
    running = request
    void request.finally(() => {
      if (running === request) running = undefined
    })
    return request
  }

  const refresh = () => running ?? read()

  const poll = () => {
    if (visibility.isVisible()) void refresh()
  }

  const start = () => {
    stopResume = visibility.onResume(() => void refresh())
    pollTimer = setInterval(poll, policy.refreshMs)
    expire()
    if (state.status !== "fresh" || now() - state.fetchedAt >= policy.refreshMs) poll()
  }

  const stop = () => {
    clearInterval(pollTimer)
    stopResume?.()
    pollTimer = undefined
    stopResume = undefined
  }

  return {
    key,
    policy,
    getState: () => state,
    subscribe(listener) {
      listeners.add(listener)
      if (listeners.size === 1) start()
      return () => {
        if (listeners.delete(listener) && listeners.size === 0) stop()
      }
    },
    refresh,
    refreshForSubmit: read,
  }
}

export interface PortalCapacityRegistry {
  /** The one store for `key`, created on first use. */
  store(key: PortalCapacityKey): PortalCapacityStore
}

export function createPortalCapacityRegistry(
  options: PortalCapacityStoreOptions,
): PortalCapacityRegistry {
  const stores = new Map<string, PortalCapacityStore>()
  return {
    store(key) {
      const id = portalCapacityKeyId(key)
      let store = stores.get(id)
      if (!store) {
        store = createPortalCapacityStore(key, options)
        stores.set(id, store)
      }
      return store
    },
  }
}
