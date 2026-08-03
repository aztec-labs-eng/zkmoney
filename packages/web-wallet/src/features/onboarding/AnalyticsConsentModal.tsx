import { useEffect, useRef } from "react"
import { Card, PrimaryGradientButton } from "@obsidion/web-ds"

/**
 * One-time opt-in prompt for anonymous usage analytics. Choice persists in local config.
 * `showModal()` supplies the backdrop, the focus trap, and inert background content; the cancel
 * handler makes Esc a decline rather than a dismissal that leaves the question unanswered.
 */
export function AnalyticsConsentModal({ onChoose }: { onChoose: (granted: boolean) => void }) {
  const ref = useRef<HTMLDialogElement>(null)

  useEffect(() => {
    ref.current?.showModal()
  }, [])

  return (
    <dialog
      ref={ref}
      onCancel={(e) => {
        e.preventDefault()
        onChoose(false)
      }}
      style={{ border: "none", background: "transparent", padding: 16, maxWidth: 392 }}
    >
      <Card radius={16} padding={24}>
        <h2 style={{ margin: "0 0 8px", fontSize: 18 }}>Help improve zk.money</h2>
        <p style={{ margin: "0 0 20px", fontSize: 14, opacity: 0.8, lineHeight: 1.5 }}>
          Share anonymous usage events — onboarding progress and timings only. Never addresses,
          tags, amounts, or anything on-chain. You can change this any time in Settings.
        </p>
        <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
          <PrimaryGradientButton title="Share anonymous data" onClick={() => onChoose(true)} />
          <PrimaryGradientButton
            title="No thanks"
            buttonStyle="dark"
            onClick={() => onChoose(false)}
          />
        </div>
      </Card>
    </dialog>
  )
}
