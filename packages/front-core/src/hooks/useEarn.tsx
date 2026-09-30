/**
 * React over the Earn port. One provider hands the adapter (or null, when no rail is wired) down
 * the tree and owns its polling; `useEarn` folds the move list, the snapshot and a clock into
 * `earnSummary` on every tick. Nothing here reads Home: that stays `useBalance().walletBalance`.
 */

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
  useSyncExternalStore,
} from "react"
import type { ReactNode } from "react"
import type React from "react"
import { EARN_TERMINAL_PHASES } from "../core/services/earn/types"
import type { EarnMove, EarnService, EarnSnapshot } from "../core/services/earn/types"
import { earnSummary } from "../core/services/earn/earnSummary"
import type { EarnSummary } from "../core/services/earn/earnSummary"
import type { EarnMoveViewOptions } from "../core/services/earn/earnMoveView"
import { EarnPreferencesStore } from "../core/services/earn/EarnPreferencesStore"
import type { EarnPreferences } from "../core/services/earn/EarnPreferencesStore"
import { useCachedRecords } from "./useCachedRecords"

/** Tick while funded under `liveEstimate`: the micro-cent estimate moves, so must the figure. */
export const EARN_ESTIMATE_TICK_MS = 120
/** Tick while a move is pending: ETAs and delayed flags run from `phaseEnteredAt`. */
export const EARN_PENDING_TICK_MS = 1000

const EarnServiceContext = createContext<EarnService | null>(null)

/**
 * Hands the adapter down the tree and runs its polling for as long as it is mounted. `null` is the
 * nothing-wired state: the route renders the unavailable card and Home hides the banner.
 */
export function EarnServiceProvider({
  service,
  children,
}: {
  service: EarnService | null
  children: ReactNode
}): React.JSX.Element {
  useEffect(() => {
    if (!service) return
    return service.start()
  }, [service])
  return <EarnServiceContext.Provider value={service}>{children}</EarnServiceContext.Provider>
}

/** The provided adapter, or null outside a provider or where no rail is wired. */
export function useEarnService(): EarnService | null {
  return useContext(EarnServiceContext)
}

/** `Date.now()` re-read every `intervalMs`; held still, with no re-renders, while null. */
function useClock(intervalMs: number | null): number {
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    if (intervalMs === null) return
    setNow(Date.now())
    const id = setInterval(() => setNow(Date.now()), intervalMs)
    return () => clearInterval(id)
  }, [intervalMs])
  return now
}

/** The cheap predicates the clock needs, read off the inputs rather than the summary they feed. */
function tickFor(service: EarnService, snapshot: EarnSnapshot, moves: EarnMove[]): number | null {
  const funded = snapshot.position !== null && snapshot.position.sharesAtomic > 0n
  if (funded && service.capabilities.liveEstimate) return EARN_ESTIMATE_TICK_MS
  if (moves.some((move) => !EARN_TERMINAL_PHASES.has(move.phase))) return EARN_PENDING_TICK_MS
  return null
}

/**
 * The screens' one read of the port. `opts` reaches every `earnMoveView`: the connected L1 wallet
 * decides whether a paused exit offers raw sUSDS, and the mock's thresholds and timeline keep
 * delayed/ETA on its clock. Throws outside a provider with a service: gate on `useEarnService()`.
 */
export function useEarn(opts?: EarnMoveViewOptions): {
  service: EarnService
  snapshot: EarnSnapshot
  moves: EarnMove[]
  /** Moves read from storage and the position read at least once, from cache or live. */
  hydrated: boolean
  summary: EarnSummary
  /** The clock the summary was built at; see `EARN_ESTIMATE_TICK_MS` and `EARN_PENDING_TICK_MS`. */
  now: number
} {
  const service = useEarnService()
  if (!service) {
    throw new Error("useEarn needs an EarnServiceProvider with a service; gate on useEarnService()")
  }
  const { records: moves, hydrated: movesHydrated } = useCachedRecords(service)
  // Bound here so an adapter written as a class keeps `this`; the snapshot's identity is its own.
  const subscribe = useCallback((listener: () => void) => service.subscribe(listener), [service])
  const getSnapshot = useCallback(() => service.getSnapshot(), [service])
  const snapshot = useSyncExternalStore(subscribe, getSnapshot)
  const now = useClock(tickFor(service, snapshot, moves))
  const { capabilities } = service
  const connectedL1Address = opts?.connectedL1Address
  const thresholds = opts?.thresholds
  const expectedMs = opts?.expectedMs
  const summary = useMemo(
    () =>
      earnSummary(snapshot, moves, capabilities, now, {
        connectedL1Address,
        thresholds,
        expectedMs,
      }),
    [snapshot, moves, capabilities, now, connectedL1Address, thresholds, expectedMs],
  )
  return { service, snapshot, moves, hydrated: movesHydrated && snapshot.hydrated, summary, now }
}

/**
 * The design-review preferences. The composition root primes the singleton once
 * (`EarnPreferencesStore.get(storage)`, where it builds the service); this hook only reads it.
 */
export function useEarnPreferences(): {
  preferences: EarnPreferences
  setPreferences: (patch: Partial<EarnPreferences>) => Promise<void>
} {
  const store = EarnPreferencesStore.get()
  useEffect(() => {
    void store.load()
  }, [store])
  const preferences = useSyncExternalStore(store.subscribe, store.getSnapshot)
  const setPreferences = useCallback((patch: Partial<EarnPreferences>) => store.set(patch), [store])
  return { preferences, setPreferences }
}
