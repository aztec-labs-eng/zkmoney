/**
 * Root-level state for the one-shot request result celebration ("Money sent!"
 * / "Request declined!"). The native sheet is NOT hosted here — per-tab
 * overlays (Home / Activity) read `useRequestResult()` and render
 * `NativeRequestResultSheetView`, following the refund-flow precedent of no
 * root-hosted native modals.
 */

import React, { createContext, useCallback, useContext, useMemo, useState } from "react"

export interface RequestResultState {
  title: string
  variant: "sent" | "declined"
}

interface RequestResultValue {
  active: RequestResultState | null
  show: (title: string, variant: "sent" | "declined") => void
  dismiss: () => void
}

const RequestResultContext = createContext<RequestResultValue | null>(null)

export function RequestResultProvider({ children }: { children: React.ReactNode }) {
  const [active, setActive] = useState<RequestResultState | null>(null)
  const show = useCallback(
    (title: string, variant: "sent" | "declined") => setActive({ title, variant }),
    [],
  )
  const dismiss = useCallback(() => setActive(null), [])
  const value = useMemo(() => ({ active, show, dismiss }), [active, show, dismiss])
  return <RequestResultContext.Provider value={value}>{children}</RequestResultContext.Provider>
}

export function useRequestResult(): RequestResultValue {
  const value = useContext(RequestResultContext)
  if (!value) throw new Error("useRequestResult must be used within RequestResultProvider")
  return value
}
