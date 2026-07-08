/**
 * Root-level state for the one-shot request result celebration ("Money sent!"
 * / "Request declined!"). The native sheet is NOT hosted here — per-tab
 * overlays (Home / Activity) read `useRequestResult()` and render
 * `NativeRequestResultSheetView`, following the refund-flow precedent of no
 * root-hosted native modals.
 */

import React, { createContext, useCallback, useContext, useMemo, useRef, useState } from "react"

export interface RequestResultState {
  title: string
  variant: "sent" | "declined"
  /** Monotonic per-show counter. Overlays key the native view on it so every
   * show() mounts a fresh sheet — a repeat show must not inherit the prior
   * sheet's timer/animation state. */
  nonce: number
}

interface RequestResultValue {
  active: RequestResultState | null
  show: (title: string, variant: "sent" | "declined") => void
  dismiss: () => void
}

const RequestResultContext = createContext<RequestResultValue | null>(null)

export function RequestResultProvider({ children }: { children: React.ReactNode }) {
  const [active, setActive] = useState<RequestResultState | null>(null)
  const nonceRef = useRef(0)
  const show = useCallback((title: string, variant: "sent" | "declined") => {
    nonceRef.current += 1
    setActive({ title, variant, nonce: nonceRef.current })
  }, [])
  const dismiss = useCallback(() => setActive(null), [])
  const value = useMemo(() => ({ active, show, dismiss }), [active, show, dismiss])
  return <RequestResultContext.Provider value={value}>{children}</RequestResultContext.Provider>
}

export function useRequestResult(): RequestResultValue {
  const value = useContext(RequestResultContext)
  if (!value) throw new Error("useRequestResult must be used within RequestResultProvider")
  return value
}
