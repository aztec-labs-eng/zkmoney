import { useCallback, useMemo, useRef, useState } from "react"
import { useLocation, useNavigate } from "react-router-dom"
import { bestEffort } from "@obsidion/core/errors"
import type { Page } from "@obsidion/front-core"
import { useStore } from "@obsidion/front-core/react"
import { useReport } from "../../errors/errorModal"
import { useAnalytics } from "../../lib/analytics"
import { countryNames } from "./countryNames"
import { actionFailed } from "@obsidion/wallet-features/failureCode"
import { openCopyFlow } from "@obsidion/wallet-features/flows/copyFlow"
import { useDomEffect } from "./useDomEffect"
import { useScreenFlow } from "./useScreenFlow"

export function useCountryName(): (code: string) => string {
  return useMemo(() => countryNames(navigator.languages), [])
}

export function useBack(fallback: string): () => void {
  const navigate = useNavigate()
  return useCallback(() => {
    const idx = (window.history.state as { idx?: number } | null)?.idx ?? 0
    if (idx > 0) navigate(-1)
    else navigate(fallback, { replace: true })
  }, [navigate, fallback])
}

export function useNextRoute(): string | undefined {
  const { state } = useLocation()
  return (state as { next?: string } | null)?.next
}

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

export function useProvingOutcome(flow: string) {
  const attempt = useRef<{ stage: string } | undefined>(undefined)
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

export function useSubmit(send: () => Promise<boolean>) {
  const [status, setStatus] = useState<"idle" | "sending" | "failed" | "sent">("idle")
  const submit = async () => {
    setStatus("sending")
    setStatus((await send()) ? "sent" : "failed")
  }
  return { status, submit }
}

const ONE_KEY = "copy"

export function useCopy(clock: Pick<Page, "now" | "seconds">) {
  const flow = useScreenFlow(clock, () => openCopyFlow({ clock, write: writeClipboard }))
  const { copied, failed } = useStore(flow.state)
  const copy = useCallback((text: string) => flow.copy(ONE_KEY, text), [flow])
  return { copied: copied !== undefined, failed, copy }
}

export function useLinkSharing(
  clock: Pick<Page, "now" | "seconds">,
  url?: string,
  title = "Request link",
  text?: string,
) {
  const { copied, copy: copyText } = useCopy(clock)

  const copy = useCallback(async () => {
    if (url) await copyText(url)
  }, [copyText, url])

  const share = useCallback(async () => {
    if (!url) return
    if (typeof navigator.share === "function") {
      try {
        await navigator.share({ title, ...(text ? { text } : {}), url })
        return
      } catch (cause) {
        if (cause instanceof DOMException && cause.name === "AbortError") return
      }
    }
    await copyText(url)
  }, [copyText, text, title, url])

  return { copied, copy, share }
}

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
