import { createContext, useContext, type ReactNode } from "react"
import type { SavingsSource } from "../core/services/savings/types"

/** Null where the profile lists no savings asset; `useSavings` then reports `available: false`. */
const SavingsContext = createContext<SavingsSource | null>(null)

export const SavingsProvider = ({
  source,
  children,
}: {
  source: SavingsSource | null
  children: ReactNode
}) => <SavingsContext.Provider value={source}>{children}</SavingsContext.Provider>

export const useSavingsSource = (): SavingsSource | null => useContext(SavingsContext)
