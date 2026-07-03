import React, { createContext, useCallback, useContext, useState } from "react"
import { useBottomSheet } from "./BottomSheetContext"

/**
 * Open/close intent for the global paylink-claim sheet (mounted once at the
 * root by `PaylinkClaimMount`). Lifting this to a context lets BOTH a deeplink
 * (which can fire over Home / on cold launch) and the manual "Claim a link"
 * entry on the Send landing drive the one sheet — instead of trapping the claim
 * overlay inside the Send tab.
 */
interface PaylinkClaimState {
  visible: boolean
  /** Canonical paylink URL to auto-parse (deeplink). Undefined for manual entry. */
  initialUrl?: string
  /** Best-effort sender label for the confirm sheet's "Sent from" card. */
  counterparty?: string
}

interface PaylinkClaimContextValue extends PaylinkClaimState {
  /** Open the claim sheet for a deeplinked paylink URL (auto-parse → confirm). */
  openClaim: (url: string, counterparty?: string) => void
  /** Open the claim flow on the manual URL-paste step. */
  openClaimManual: () => void
  close: () => void
}

const PaylinkClaimContext = createContext<PaylinkClaimContextValue>({
  visible: false,
  openClaim: () => {},
  openClaimManual: () => {},
  close: () => {},
})

export function PaylinkClaimProvider({ children }: { children: React.ReactNode }) {
  const { setTabBarHidden } = useBottomSheet()
  const [state, setState] = useState<PaylinkClaimState>({ visible: false })

  const openClaim = useCallback(
    (url: string, counterparty?: string) => {
      setState({ visible: true, initialUrl: url, counterparty })
      setTabBarHidden(true)
    },
    [setTabBarHidden],
  )

  const openClaimManual = useCallback(() => {
    setState({ visible: true, initialUrl: undefined, counterparty: undefined })
    setTabBarHidden(true)
  }, [setTabBarHidden])

  const close = useCallback(() => {
    setState({ visible: false, initialUrl: undefined, counterparty: undefined })
    setTabBarHidden(false)
  }, [setTabBarHidden])

  return (
    <PaylinkClaimContext.Provider value={{ ...state, openClaim, openClaimManual, close }}>
      {children}
    </PaylinkClaimContext.Provider>
  )
}

export function usePaylinkClaim() {
  return useContext(PaylinkClaimContext)
}
