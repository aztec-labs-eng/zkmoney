import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from "react"
import { useLocation, useNavigate } from "react-router-dom"
import { showReportableError } from "../errors/errorModal"
import { failureCode, fireEvent } from "../lib/analytics"

/**
 * History-aware back for ScreenNavBar arrows: pop the browser history when this isn't the first
 * in-app entry, else go to the screen's structural parent (deep link / refresh / new tab).
 * react-router's BrowserRouter stamps `idx` (entry depth) into history.state.
 */
export function useBack(fallback: string): () => void {
  const navigate = useNavigate()
  return useCallback(() => {
    const idx = (window.history.state as { idx?: number } | null)?.idx ?? 0
    if (idx > 0) navigate(-1)
    else navigate(fallback)
  }, [navigate, fallback])
}

/**
 * Where to land once entry finishes, carried as router state by whoever sent the visitor to /enter
 * or /claim. Absent for a direct visit, which lands on the wallet home.
 */
export function useNextRoute(): string | undefined {
  const { state } = useLocation()
  return (state as { next?: string } | null)?.next
}

/** Busy state around a screen action; failures open the reportable error modal and reach analytics. */
export function useAsyncAction() {
  const [busy, setBusy] = useState(false)

  const run = useCallback(async (fn: () => Promise<void>, actionName?: string) => {
    setBusy(true)
    try {
      await fn()
    } catch (e) {
      // Same context convention as the screens that own their own catch (e.g. "withdraw:submit").
      showReportableError(e, actionName ?? "action")
      if (actionName) fireEvent("action_failed", { action: actionName, code: failureCode(e) })
    } finally {
      setBusy(false)
    }
  }, [])

  return { busy, run }
}

const MOBILE_QUERY = "(max-width: 900px)"

/** True below the shell's mobile breakpoint (drawer nav, no right rail, scanner available). */
export function useIsMobile(): boolean {
  const subscribe = useCallback((onChange: () => void) => {
    const mql = window.matchMedia(MOBILE_QUERY)
    mql.addEventListener("change", onChange)
    return () => mql.removeEventListener("change", onChange)
  }, [])
  return useSyncExternalStore(subscribe, () => window.matchMedia(MOBILE_QUERY).matches)
}

/** Clipboard write with a 2s "Copied!" indicator; the timer dies with the component. */
export function useCopy() {
  const [copied, setCopied] = useState(false)
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined)

  useEffect(() => () => clearTimeout(timer.current), [])

  const copy = useCallback(async (text: string) => {
    await navigator.clipboard.writeText(text)
    setCopied(true)
    clearTimeout(timer.current)
    timer.current = setTimeout(() => setCopied(false), 2000)
  }, [])

  return { copied, copy }
}
