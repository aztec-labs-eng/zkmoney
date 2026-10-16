import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react"
import type { SavingsPosition, SavingsSource } from "../core/services/savings/types"
import { useCachedRecords } from "../hooks/useCachedRecords"

export const SAVINGS_READ_INTERVAL_MS = 60_000

const NO_MOVES = { load: async () => {}, list: () => [], onListChanged: () => () => {} }
const defaultScheduler = {
  setInterval: (callback: () => void, ms: number): unknown => setInterval(callback, ms),
  clearInterval: (handle: unknown) => clearInterval(handle as ReturnType<typeof setInterval>),
}

interface PositionRead {
  source: SavingsSource | null
  pending?: Promise<void>
  again: boolean
}

interface SavingsContextValue {
  /** Null where the profile lists no savings asset; `useSavings` then reports `available: false`. */
  source: SavingsSource | null
  position: SavingsPosition | null
  /** True once the first read has answered, with a figure or not. */
  hydrated: boolean
  refresh(): Promise<void>
}

const SavingsContext = createContext<SavingsContextValue>({
  source: null,
  position: null,
  hydrated: false,
  refresh: async () => {},
})

/** Holds the source and one position read for every Savings surface, re-read on a cadence and after each claim. */
export function SavingsProvider({
  source,
  children,
  scheduler = defaultScheduler,
}: {
  source: SavingsSource | null
  children: ReactNode
  scheduler?: {
    setInterval(callback: () => void, ms: number): unknown
    clearInterval(handle: unknown): void
  }
}) {
  const { records: moves } = useCachedRecords(source?.moves ?? NO_MOVES)
  // A new source starts unread; repeated refreshes share one read and one follow-up.
  const [read, setRead] = useState<{ source: SavingsSource; position: SavingsPosition | null }>()
  const session = useRef<PositionRead>(undefined)
  useEffect(() => {
    session.current = { source, again: false }
    return () => {
      session.current = undefined
    }
  }, [source])
  const refresh = useCallback((followUp = true): Promise<void> => {
    const current = session.current
    if (!source || current?.source !== source) return Promise.resolve()
    if (current.pending) {
      if (followUp) current.again = true
      return current.pending
    }
    const run = async () => {
      do {
        current.again = false
        let position: SavingsPosition | undefined
        try {
          position = await source.read()
        } catch (err) {
          console.warn("[useSavings] position read failed:", err)
        }
        if (session.current !== current) return
        if (!current.again) {
          setRead((prev) => ({
            source,
            position: position ?? (prev?.source === source ? prev.position : null),
          }))
        }
      } while (current.again)
    }
    const pending = run().finally(() => {
      current.pending = undefined
    })
    current.pending = pending
    return pending
  }, [source])
  const current = read?.source === source ? read : undefined
  const position = current?.position ?? null
  const hydrated = !!current
  const claimed = moves.filter((move) => move.deposit?.claimed).length
  useEffect(() => {
    if (!source) return
    void refresh()
    const timer = scheduler.setInterval(() => void refresh(false), SAVINGS_READ_INTERVAL_MS)
    return () => scheduler.clearInterval(timer)
  }, [source, refresh, claimed, scheduler])
  const value = useMemo(
    () => ({ source, position, hydrated, refresh }),
    [source, position, hydrated, refresh],
  )
  return <SavingsContext.Provider value={value}>{children}</SavingsContext.Provider>
}

export const useSavingsSource = (): SavingsSource | null => useContext(SavingsContext).source

/** The shared position: what the shares are worth and the vault's share price. */
export function useSavingsPosition(): Pick<
  SavingsContextValue,
  "position" | "hydrated" | "refresh"
> {
  const { position, hydrated, refresh } = useContext(SavingsContext)
  return { position, hydrated, refresh }
}
