import { useRef, useState, type CSSProperties, type ReactNode } from "react"
import { fmt } from "../../lib/fmt"
import { clearSiteData, type Leftover } from "../../platform/storage/clearSiteData"
import copy from "./ResetScreen.copy"

export const RESET_PATH = "/reset"

// Self-styled: the design-system CSS loads with the wallet chunk, after the wallet's own styles.
// The page and ink colors follow the theme that index.html applies. Light takes its boot canvas;
// dark keeps this page's own #0b0b10.
const themeCss =
  ".ww-reset{--reset-bg:#0b0b10;--reset-ink:255,255,255}" +
  ':root[data-theme="light"] .ww-reset{--reset-bg:var(--boot-bg);--reset-ink:27,25,48}'
const page: CSSProperties = {
  minHeight: "100dvh",
  display: "flex",
  alignItems: "center",
  justifyContent: "center",
  padding: 24,
  boxSizing: "border-box",
  background: "var(--reset-bg)",
  color: "rgb(var(--reset-ink))",
  fontFamily: "system-ui, -apple-system, sans-serif",
}
const card: CSSProperties = {
  maxWidth: 420,
  display: "flex",
  flexDirection: "column",
  gap: 16,
  textAlign: "center",
}
const title: CSSProperties = { margin: 0, fontSize: 24, fontWeight: 700 }
const body: CSSProperties = { margin: 0, color: "rgba(var(--reset-ink), 0.7)", lineHeight: 1.5 }
const list: CSSProperties = { ...body, padding: 0, listStyle: "none" }
const actions: CSSProperties = { display: "flex", gap: 12, justifyContent: "center" }

const buttonBase: CSSProperties = {
  flex: 1,
  minHeight: 48,
  padding: "0 20px",
  border: "1px solid rgba(var(--reset-ink), 0.2)",
  borderRadius: 999,
  background: "rgba(var(--reset-ink), 0.08)",
  color: "rgb(var(--reset-ink))",
  font: "inherit",
  fontWeight: 600,
  cursor: "pointer",
}
const dangerButton: CSSProperties = { ...buttonBase, background: "#d6334c", color: "#fff" }
const spinnerCss =
  "@keyframes ww-reset-spin{to{transform:rotate(360deg)}}" +
  ".ww-reset-spinner{display:inline-block;width:16px;height:16px;margin-right:8px;vertical-align:-3px;" +
  "border:2px solid rgba(255,255,255,.4);border-top-color:#fff;border-radius:50%;" +
  "animation:ww-reset-spin .8s linear infinite;will-change:transform}"

function Button({
  children,
  danger,
  busy,
  onClick,
}: {
  children: ReactNode
  danger?: boolean
  busy?: boolean
  onClick: () => void
}) {
  return (
    <button
      type="button"
      disabled={busy}
      aria-busy={busy}
      onClick={onClick}
      style={danger ? dangerButton : buttonBase}
    >
      {busy && <span className="ww-reset-spinner" aria-hidden />}
      {children}
    </button>
  )
}

const leave = () => location.replace("/")

/**
 * The last-resort reset: deletes this browser's wallet data, then reloads. It renders before the
 * wallet boots so none of the wallet's files are open in this tab, and so it works when the wallet
 * itself won't start. Opening the link alone never deletes anything.
 */
export function ResetScreen({ clear = clearSiteData }: { clear?: () => Promise<Leftover[]> }) {
  const [clearing, setClearing] = useState(false)
  const [left, setLeft] = useState<Leftover[]>()
  const attempt = useRef<Promise<Leftover[]>>(undefined)

  const start = () => {
    if (attempt.current) return
    setClearing(true)
    attempt.current = clear()
    void attempt.current.then((result) => {
      attempt.current = undefined
      if (result.length === 0) return leave()
      setClearing(false)
      setLeft(result)
    })
  }

  return (
    <main className="ww-reset" style={page}>
      <style>{themeCss + spinnerCss}</style>
      {left ? (
        <div style={card}>
          <h1 style={title}>{copy.left.title}</h1>
          <ul style={list}>
            {[
              ...new Set(
                left.map((l) =>
                  fmt(copy.leftover, { kind: copy.kinds[l.kind], reason: copy.reasons[l.reason] }),
                ),
              ),
            ].map((line) => (
              <li key={line}>{line}</li>
            ))}
          </ul>
          {left.some((l) => l.reason !== "unavailable") && (
            <p style={body}>{copy.left.closeTabs}</p>
          )}
          <div style={actions}>
            {!clearing && <Button onClick={leave}>{copy.left.continue}</Button>}
            <Button danger busy={clearing} onClick={start}>
              {copy.left.tryAgain}
            </Button>
          </div>
        </div>
      ) : (
        <div style={card}>
          <h1 style={title}>{copy.confirm.title}</h1>
          <p style={body}>{copy.confirm.body}</p>
          <p style={body}>{copy.confirm.closeTabs}</p>
          <div style={actions}>
            {!clearing && <Button onClick={leave}>{copy.confirm.cancel}</Button>}
            <Button danger busy={clearing} onClick={start}>
              {copy.confirm.clear}
            </Button>
          </div>
        </div>
      )}
    </main>
  )
}
