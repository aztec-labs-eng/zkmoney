import { createContext, useCallback, useContext, useMemo, type ReactNode } from "react"
import { savingsValue } from "../core/services/savings/savingsMath"
import type { SavingsPosition, SavingsPrice, SavingsSource } from "../core/services/savings/types"
import { selectEntry, type BalanceEntry } from "../engine/balances"
import type { RecordSet } from "../engine/persistentStore"
import type { ReadonlyStore } from "../engine/store"
import { useStore } from "../hooks/useStore"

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
 * balance store, as Main's balance, valued at the vault's share price the session reads.
 */
export function SavingsProvider({
  source,
  balances,
  price: prices,
  refresh,
  children,
}: {
  source: SavingsSource | null
  balances: ReadonlyStore<RecordSet<BalanceEntry>>
  /** Undefined until the first read answers, null while none has been read. */
  price: ReadonlyStore<SavingsPrice | null | undefined>
  /** Reads the price again now. */
  refresh(): Promise<void>
  children: ReactNode
}) {
  const entry = useStore(
    balances,
    useCallback(
      (records: RecordSet<BalanceEntry>) =>
        source && selectEntry(records, source.balance.scope, source.balance.tokenAddress),
      [source],
    ),
  )
  const shares = entry?.atomic

  const read = useStore(prices)
  const price = source ? read : undefined
  const hydrated = price !== undefined && shares !== undefined
  const position = useMemo<SavingsPosition | null>(
    () =>
      price && shares !== undefined
        ? {
            shares,
            value: savingsValue(shares, price.sharePrice),
            ...price,
            sharesReadAt: entry?.readAt,
          }
        : null,
    [price, shares, entry?.readAt],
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
