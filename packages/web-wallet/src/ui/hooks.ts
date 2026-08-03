import { useCallback, useEffect, useRef, useState } from "react"
import { failureCode, fireEvent } from "../lib/analytics"

/** Busy/error state around a screen action; errors render in the screen's Toast.
 *  A named action reports its failures to analytics. */
export function useAsyncAction() {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string>()

  const run = useCallback(async (fn: () => Promise<void>, actionName?: string) => {
    setBusy(true)
    setError(undefined)
    try {
      await fn()
    } catch (e) {
      const message = e instanceof Error ? e.message : String(e)
      setError(message)
      if (actionName) fireEvent("action_failed", { action: actionName, code: failureCode(e) })
    } finally {
      setBusy(false)
    }
  }, [])

  return { busy, error, setError, run }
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
