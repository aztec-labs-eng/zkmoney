import { createContext, useContext, ReactNode } from "react"
import { assert } from "ts-essentials"
import type { AddressScreener } from "src/core"

const ScreeningContext = createContext<AddressScreener | undefined>(undefined)

/** Provides the app's one AddressScreener; unconfigured builds pass `passThroughScreener`. */
export const ScreeningProvider = ({
  children,
  screener,
}: {
  children: ReactNode
  screener: AddressScreener
}) => {
  return <ScreeningContext.Provider value={screener}>{children}</ScreeningContext.Provider>
}

export const useScreener = (): AddressScreener => {
  const context = useContext(ScreeningContext)
  assert(context, "useScreener must be used within a ScreeningProvider")
  return context
}

/**
 * The screener where a provider is mounted, null where none is. For a component that is only
 * sometimes rendered under one and should fall silent rather than throw.
 */
export const useOptionalScreener = (): AddressScreener | null =>
  useContext(ScreeningContext) ?? null
