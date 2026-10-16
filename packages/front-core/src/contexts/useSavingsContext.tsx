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
import { BalanceStorage } from "../core/storages/BalanceStorage"
import { savingsValue } from "../core/services/savings/savingsMath"
import type { SavingsPosition, SavingsPrice, SavingsSource } from "../core/services/savings/types"
import { useCachedRecords } from "../hooks/useCachedRecords"

export const SAVINGS_PRICE_INTERVAL_MS = 60_000

const NO_BALANCES = { load: async () => {}, list: () => [], onListChanged: () => () => {} }

const defaultScheduler = {
  setInterval: (callback: () => void, ms: number): unknown => setInterval(callback, ms),
  clearInterval: (handle: unknown) => clearInterval(handle as ReturnType<typeof setInterval>),
}

interface PriceRead {
  source: SavingsSource | null
  pending?: Promise<void>
  again: boolean
}

interface SavingsContextValue {
  /** Null where the profile lists no savings asset; `useSavings` then reports `available: false`. */
  source: SavingsSource | null
  position: SavingsPosition | null
  /** True once the shares held are known and the first price read has answered, with a price or not. */
  hydrated: boolean
  refresh(): Promise<void>
}

const SavingsContext = createContext<SavingsContextValue>({
  source: null,
  position: null,
  hydrated: false,
  refresh: async () => {},
})

/**
 * Holds the Savings position for every Savings surface: the shares the wallet's sync keeps in the
 * balance store, as Main's balance, valued at the vault's share price read on L1 on a cadence.
 */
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
  const { records: balances } = useCachedRecords(
    useMemo(() => (source ? BalanceStorage.get() : NO_BALANCES), [source]),
  )
  const record =
    source &&
    balances.find(
      (b) => b.scope === source.balance.scope && b.tokenAddress === source.balance.tokenAddress,
    )
  const shares = useMemo(() => {
    try {
      return record ? BigInt(record.balance) : undefined
    } catch {
      return undefined
    }
  }, [record])

  // A new source starts unread; repeated refreshes share one read and one follow-up.
  const [read, setRead] = useState<{ source: SavingsSource; price: SavingsPrice | null }>()
  const session = useRef<PriceRead>(undefined)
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
        let price: SavingsPrice | undefined
        try {
          price = await source.readPrice()
        } catch (err) {
          console.warn("[useSavings] price read failed:", err)
        }
        if (session.current !== current) return
        if (!current.again) {
          setRead((prev) => ({
            source,
            price: price ?? (prev?.source === source ? prev.price : null),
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
  useEffect(() => {
    if (!source) return
    void refresh()
    const timer = scheduler.setInterval(() => void refresh(false), SAVINGS_PRICE_INTERVAL_MS)
    return () => scheduler.clearInterval(timer)
  }, [source, refresh, scheduler])

  const price = read?.source === source ? read.price : undefined
  const hydrated = price !== undefined && shares !== undefined
  const position = useMemo<SavingsPosition | null>(
    () =>
      price && shares !== undefined
        ? {
            shares,
            value: savingsValue(shares, price.sharePrice),
            ...price,
            sharesReadAt: record?.updatedAt,
          }
        : null,
    [price, shares, record?.updatedAt],
  )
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
