/**
 * Global controller for the in-app transaction toast. The native toast view is
 * NOT hosted here — `TransactionToastMount` reads `useTransactionToast()` and
 * renders `NativeTransactionToastView` once over every tab (mirrors the
 * RequestResult provider/mount split).
 *
 * The Send flow (`usePaymentFlow`) drives it: `showLoading` at the at-signature
 * hand-off + on each proving stage, then `showSuccess` when the tx mines or
 * `showError` on failure. Success/error auto-dismiss after 5s; loading persists
 * until replaced.
 */

import React, { createContext, useCallback, useContext, useMemo, useRef, useState } from "react"

export type TransactionToastStatus = "loading" | "success" | "error"

export interface TransactionToastState {
  status: TransactionToastStatus
  message: string
  /** Monotonic per-show counter. The mount keys the native view on it so a
   * repeat show re-mounts + re-animates instead of inheriting prior state. */
  nonce: number
}

interface TransactionToastValue {
  active: TransactionToastState | null
  showLoading: (message: string) => void
  showSuccess: (message: string) => void
  showError: (message: string) => void
  dismiss: () => void
}

const AUTO_DISMISS_MS = 5000

const TransactionToastContext = createContext<TransactionToastValue | null>(null)

export function TransactionToastProvider({ children }: { children: React.ReactNode }) {
  const [active, setActive] = useState<TransactionToastState | null>(null)
  const nonceRef = useRef(0)
  const dismissTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)

  const clearTimer = useCallback(() => {
    if (dismissTimerRef.current) {
      clearTimeout(dismissTimerRef.current)
      dismissTimerRef.current = null
    }
  }, [])

  const dismiss = useCallback(() => {
    clearTimer()
    setActive(null)
  }, [clearTimer])

  const show = useCallback(
    (status: TransactionToastStatus, message: string) => {
      clearTimer()
      nonceRef.current += 1
      setActive({ status, message, nonce: nonceRef.current })
      // Loading persists until the flow replaces it; terminal states time out.
      if (status !== "loading") {
        dismissTimerRef.current = setTimeout(() => setActive(null), AUTO_DISMISS_MS)
      }
    },
    [clearTimer],
  )

  const showLoading = useCallback((message: string) => show("loading", message), [show])
  const showSuccess = useCallback((message: string) => show("success", message), [show])
  const showError = useCallback((message: string) => show("error", message), [show])

  const value = useMemo(
    () => ({ active, showLoading, showSuccess, showError, dismiss }),
    [active, showLoading, showSuccess, showError, dismiss],
  )
  return (
    <TransactionToastContext.Provider value={value}>{children}</TransactionToastContext.Provider>
  )
}

export function useTransactionToast(): TransactionToastValue {
  const value = useContext(TransactionToastContext)
  if (!value) throw new Error("useTransactionToast must be used within TransactionToastProvider")
  return value
}
