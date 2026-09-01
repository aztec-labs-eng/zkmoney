import { useCallback, useEffect, useRef, useState } from "react"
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

  const run = useCallback(
    async (fn: () => Promise<void>, actionName?: string, reportContext?: string) => {
      setBusy(true)
      try {
        await fn()
      } catch (e) {
        // Same context convention as the screens that own their own catch (e.g. "withdraw:submit");
        // reportContext groups several actions under one triage label without renaming them.
        showReportableError(e, reportContext ?? actionName ?? "action")
        if (actionName) fireEvent("action_failed", { action: actionName, code: failureCode(e) })
      } finally {
        setBusy(false)
      }
    },
    [],
  )

  return { busy, run }
}

/**
 * Put `text` on the clipboard. The async Clipboard API exists only in secure contexts (https or
 * localhost); a dev server reached over plain http by another host has none, so the legacy
 * selection-based copy, which still works inside a click, is the fallback.
 */
export async function writeClipboard(text: string): Promise<boolean> {
  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text)
      return true
    }
  } catch {
    // Fall through to the selection-based copy.
  }
  const area = document.createElement("textarea")
  area.value = text
  area.setAttribute("readonly", "")
  area.style.position = "fixed"
  area.style.opacity = "0"
  document.body.appendChild(area)
  area.select()
  let ok = false
  try {
    ok = document.execCommand("copy")
  } catch {
    ok = false
  }
  area.remove()
  return ok
}

/**
 * Proving-outcome signals for a screen with a long-running in-flight phase. While `active`:
 * page teardown (tab close, hard navigation) fires `proving_abandoned` via the keepalive POST,
 * and an in-app unmount (route change) fires `proving_cancelled`. A tx that completes or fails
 * flips `active` off first, so neither fires. `active` spans the whole in-flight phase (building,
 * proving, submitting, and any pre-prove sign-in) — `stage` is stamped on the event so analysis
 * can separate a true mid-prove exit from the surrounding stages.
 */
export function useProvingOutcome(active: boolean, flow: string, stage?: string): void {
  const activeRef = useRef(active)
  activeRef.current = active
  const stageRef = useRef(stage)
  stageRef.current = stage

  useEffect(() => {
    if (!active) return
    const onPageHide = () => fireEvent("proving_abandoned", { flow, stage: stageRef.current })
    window.addEventListener("pagehide", onPageHide)
    return () => window.removeEventListener("pagehide", onPageHide)
  }, [active, flow])

  useEffect(
    () => () => {
      if (activeRef.current) fireEvent("proving_cancelled", { flow, stage: stageRef.current })
    },
    [flow],
  )
}

/** Clipboard write with a 2s "Copied!" indicator; the timer dies with the component. */
export function useCopy() {
  const [copied, setCopied] = useState(false)
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined)

  useEffect(() => () => clearTimeout(timer.current), [])

  // A refused clipboard (permission denied, no gesture, insecure context) is ordinary and
  // recoverable: swallow it so it cannot reach the global unhandled-rejection handler and
  // surface as a crash dialog. The unchanged label is the signal nothing was copied.
  const copy = useCallback(async (text: string) => {
    if (!(await writeClipboard(text))) return false
    setCopied(true)
    clearTimeout(timer.current)
    timer.current = setTimeout(() => setCopied(false), 2000)
    return true
  }, [])

  return { copied, copy }
}

/** Web Share of a link, with clipboard fallback where the API is absent or declines. */
export function useLinkSharing(url?: string, title = "Payment request") {
  const { copied, copy: copyText } = useCopy()

  const copy = useCallback(async () => {
    if (url) await copyText(url)
  }, [copyText, url])

  const share = useCallback(async () => {
    if (!url) return
    if (typeof navigator.share === "function") {
      try {
        await navigator.share({ title, url })
        return
      } catch (cause) {
        if (cause instanceof DOMException && cause.name === "AbortError") return
      }
    }
    await copyText(url)
  }, [copyText, title, url])

  return { copied, copy, share }
}
