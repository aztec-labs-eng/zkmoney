import { useEffect, useRef, useState } from "react"
import { PrimaryGradientButton } from "@obsidion/web-ds"
import { showErrorModal, subscribeErrorModal, type ErrorModalPayload } from "./errorModal"
import { shareErrorReport } from "./shareErrorReport"

/** Uncaught errors and promise rejections — nothing caught them, so no screen Toast owns them. */
function surfaceUncaught(raw: unknown): void {
  const err = raw instanceof Error ? raw : new Error(String(raw))
  showErrorModal({
    title: "Unexpected error",
    message: err.message,
    detail: err.stack,
    showReport: true,
    context: "unhandled",
  })
}

/**
 * Global mount for the unified error/info modal. Lives at the root (over every
 * route); any catch block surfaces it via `showErrorModal()`.
 */
export function ErrorModalHost() {
  const [payload, setPayload] = useState<ErrorModalPayload | null>(null)
  const [reportLabel, setReportLabel] = useState("Report")
  // Errors arriving while one is visible queue behind it instead of replacing
  // a message the user is reading.
  const queueRef = useRef<ErrorModalPayload[]>([])
  useEffect(
    () =>
      subscribeErrorModal((next) => {
        if (next === null) {
          setPayload(queueRef.current.shift() ?? null)
          return
        }
        setPayload((current) => {
          if (current) {
            if (queueRef.current.length < 3) queueRef.current.push(next)
            return current
          }
          return next
        })
      }),
    [],
  )

  useEffect(() => {
    const onError = (e: ErrorEvent) => surfaceUncaught(e.error ?? e.message)
    const onRejection = (e: PromiseRejectionEvent) => {
      e.preventDefault() // handled: keep the default console spam down
      surfaceUncaught(e.reason)
    }
    window.addEventListener("error", onError)
    window.addEventListener("unhandledrejection", onRejection)
    return () => {
      window.removeEventListener("error", onError)
      window.removeEventListener("unhandledrejection", onRejection)
    }
  }, [])

  if (!payload) return null

  const dismiss = () => {
    setReportLabel("Report")
    setPayload(queueRef.current.shift() ?? null)
  }
  const report = async () => {
    try {
      if ((await shareErrorReport(payload)) === "copied") setReportLabel("Copied")
    } catch {
      // Share sheet cancelled — nothing to do.
    }
  }

  return (
    <div className="ww-modal-overlay" style={{ zIndex: 100 }} onClick={dismiss}>
      <div
        className="ww-modal"
        role="alertdialog"
        aria-label={payload.title}
        onClick={(e) => e.stopPropagation()}
        style={{ display: "flex", flexDirection: "column", gap: 16 }}
      >
        <span
          className="zkm-type-title-sm"
          style={{ color: "var(--text-primary)", fontFamily: "var(--font-display)" }}
        >
          {payload.title}
        </span>
        <span style={{ color: "var(--text-secondary)", fontFamily: "var(--font-body)", fontSize: 15 }}>
          {payload.message}
        </span>
        {payload.detail && (
          <span
            style={{
              color: "var(--text-secondary)",
              opacity: 0.7,
              fontFamily: "var(--font-body)",
              fontSize: 12,
              whiteSpace: "pre-wrap",
              wordBreak: "break-word",
              maxHeight: 120,
              overflowY: "auto",
            }}
          >
            {payload.detail}
          </span>
        )}
        <div style={{ display: "flex", gap: 12 }}>
          <PrimaryGradientButton title="OK" buttonStyle="dark" onClick={dismiss} style={{ flex: 1 }} />
          {payload.showReport && (
            <PrimaryGradientButton title={reportLabel} onClick={() => void report()} style={{ flex: 1 }} />
          )}
        </div>
      </div>
    </div>
  )
}
