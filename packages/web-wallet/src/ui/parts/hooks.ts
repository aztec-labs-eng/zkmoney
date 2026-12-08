import { useCallback, useMemo, useRef, useState } from "react"
import { useLocation, useNavigate } from "react-router-dom"
import { bestEffort } from "@obsidion/core/errors"
import type { Page } from "@obsidion/front-core"
import { useStore } from "@obsidion/front-core/react"
import { useReport } from "../../errors/errorModal"
import { useAnalytics } from "../../lib/analytics"
import { actionFailed } from "@obsidion/wallet-features/failureCode"
import { openCopyFlow } from "@obsidion/wallet-features/flows/copyFlow"
import { useDomEffect } from "./useDomEffect"
import { useScreenFlow } from "./useScreenFlow"

/**
 * History-aware back for ScreenNavBar arrows: pop the browser history when this isn't the first
 * in-app entry, else replace it with the screen's structural parent (deep link / refresh / new tab),
 * so browser back cannot return to the screen just left.
 * react-router's BrowserRouter stamps `idx` (entry depth) into history.state.
 */
export function useBack(fallback: string): () => void {
  const navigate = useNavigate()
  return useCallback(() => {
    const idx = (window.history.state as { idx?: number } | null)?.idx ?? 0
    if (idx > 0) navigate(-1)
    else navigate(fallback, { replace: true })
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

/**
 * Busy state around a screen action; failures open the reportable error modal and reach analytics.
 * `busy` follows the latest run: an earlier run that settles while a newer one is still going
 * (an attempt aborted and restarted) does not clear it.
 */
export function useAsyncAction() {
  const [busy, setBusy] = useState(false)
  const latest = useRef(0)
  const analytics = useAnalytics()
  const report = useReport()

  const run = useCallback(
    async (fn: () => Promise<void>, actionName?: string, reportContext?: string) => {
      const mine = ++latest.current
      setBusy(true)
      try {
        await fn()
      } catch (e) {
        // Same context convention as the screens that own their own catch (e.g. "withdraw:submit");
        // reportContext groups several actions under one triage label without renaming them.
        report(e, reportContext ?? actionName ?? "action")
        if (actionName) actionFailed(analytics.fireEvent, actionName, e)
      } finally {
        if (latest.current === mine) setBusy(false)
      }
    },
    [analytics, report],
  )

  return { busy, run }
}

/**
 * Put `text` on the clipboard. The async Clipboard API exists only in secure contexts (https or
 * localhost); a dev server reached over plain http by another host has none, so the legacy
 * selection-based copy, which still works inside a click, is the fallback.
 */
export async function writeClipboard(text: string): Promise<boolean> {
  const asyncCopy = async () => {
    if (!navigator.clipboard?.writeText) return false
    await navigator.clipboard.writeText(text)
    return true
  }
  if (await bestEffort("unknown", asyncCopy())) return true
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
 * Track one attempt while this screen owns it. Finish tracking before a background handoff,
 * completion, or failure; cancel only when the flow accepts a user cancellation. These updates
 * are synchronous because navigation can unmount the screen before a state update renders.
 * Leaving an unfinished attempt reports cancellation (in-app) or abandonment (page teardown).
 * Stages include preparation and submission as well as proving.
 */
export function useProvingOutcome(flow: string) {
  const attempt = useRef<{ stage: string } | undefined>(undefined)
  // Lets go of the flow this attempt's passkey signatures are reported under.
  const releaseFlow = useRef<(() => void) | undefined>(undefined)
  const analytics = useAnalytics()
  const report = useCallback(
    (event: "proving_cancelled" | "proving_abandoned") => {
      releaseFlow.current?.()
      if (!attempt.current) return
      const { stage } = attempt.current
      attempt.current = undefined
      analytics.fireEvent(event, { flow, stage })
    },
    [analytics, flow],
  )

  useScreenFlow(report, (latest) => ({
    start(signal: AbortSignal) {
      const onPageHide = () => latest()("proving_abandoned")
      window.addEventListener("pagehide", onPageHide)
      signal.addEventListener(
        "abort",
        () => {
          window.removeEventListener("pagehide", onPageHide)
          latest()("proving_cancelled")
        },
        { once: true },
      )
    },
  }))

  return useMemo(
    () => ({
      start: (stage: string) => {
        attempt.current = { stage }
        releaseFlow.current?.()
        releaseFlow.current = analytics.passkeys.holdSigningFlow(flow)
      },
      updateStage: (stage: string) => {
        if (attempt.current) attempt.current.stage = stage
      },
      finish: () => {
        attempt.current = undefined
        releaseFlow.current?.()
      },
      cancel: () => report("proving_cancelled"),
    }),
    [analytics, report, flow],
  )
}

/** A send the user starts from a button, and how it went. */
export function useSubmit(send: () => Promise<boolean>) {
  const [status, setStatus] = useState<"idle" | "sending" | "failed" | "sent">("idle")
  const submit = async () => {
    setStatus("sending")
    setStatus((await send()) ? "sent" : "failed")
  }
  return { status, submit }
}

/** The key every copy of {@link useCopy} shows under: its screen has one copy button. */
const ONE_KEY = "copy"

/**
 * Clipboard write with a "Copied" beat on the page's clock; the beat ends with the component. A
 * refused clipboard (permission denied, no gesture, insecure context) is ordinary and recoverable,
 * so it never throws: `failed` is the signal nothing was copied.
 */
export function useCopy(clock: Pick<Page, "now" | "seconds">) {
  const flow = useScreenFlow(clock, () => openCopyFlow({ clock, write: writeClipboard }))
  const { copied, failed } = useStore(flow.state)
  const copy = useCallback((text: string) => flow.copy(ONE_KEY, text), [flow])
  return { copied: copied !== undefined, failed, copy }
}

/** Web Share of a link, with clipboard fallback where the API is absent or declines. `text` rides
 * along so the message is a sentence with a link in it rather than a bare URL. */
export function useLinkSharing(
  clock: Pick<Page, "now" | "seconds">,
  url?: string,
  title = "Request link",
  text?: string,
) {
  const { copied, copy: copyText } = useCopy(clock)

  /** Hands out `url`, or `shown` in its place, as a link just minted for the click. */
  const copy = useCallback(
    async (shown?: { url: string }) => {
      const link = shown?.url ?? url
      if (link) await copyText(link)
    },
    [copyText, url],
  )

  const share = useCallback(
    async (shown?: { url: string; text?: string }) => {
      const link = shown?.url ?? url
      const words = shown?.url ? shown.text : text
      if (!link) return
      if (typeof navigator.share === "function") {
        try {
          await navigator.share({ title, ...(words ? { text: words } : {}), url: link })
          return
        } catch (cause) {
          if (cause instanceof DOMException && cause.name === "AbortError") return
        }
      }
      await copyText(link)
    },
    [copyText, text, title, url],
  )

  return { copied, copy, share }
}

/** Keeps the screen on while `active`. The browser drops the lock when the page hides, so it is taken again on return. */
export function useWakeLock(active: boolean): void {
  useDomEffect(() => {
    if (!active || typeof navigator === "undefined" || !("wakeLock" in navigator)) return
    let lock: WakeLockSentinel | undefined
    let done = false
    const take = () => {
      if (document.visibilityState !== "visible") return
      void bestEffort("unknown", navigator.wakeLock.request("screen")).then((l) => {
        if (!l) return
        if (done) void bestEffort("unknown", l.release())
        else lock = l
      })
    }
    take()
    document.addEventListener("visibilitychange", take)
    return () => {
      done = true
      document.removeEventListener("visibilitychange", take)
      if (lock) void bestEffort("unknown", lock.release())
    }
  }, [active])
}
