import { useRef } from "react"
import { useStore } from "@obsidion/front-core/react"
import { Card, PrimaryGradientButton } from "@obsidion/web-ds"
import { useDemoMode } from "../../../dev/demoFlag"
import { ANALYTICS_CONSENT_COPY } from "../../../lib/analytics"
import { saveSetting } from "../../../platform/storage/deviceKeys"
import { useSession } from "../../../session/session"
import { isTagPresentationPending } from "@obsidion/front-core"
import copy from "@obsidion/wallet-features/onboarding/AnalyticsConsentModal/AnalyticsConsentModal.copy"
import { useDomEffect } from "../../parts/useDomEffect"

export function AnalyticsConsentPrompt() {
  const demoMode = useDemoMode()
  const { database, device, registrations, identity } = useSession()
  const asked = useStore(device, (s) => s.consentAsked)
  const entered = useStore(identity).value
  useStore(registrations.view)
  const ended = !!entered && !isTagPresentationPending(registrations, entered)
  if (asked || !ended || demoMode.active()) return null
  return (
    <AnalyticsConsentModal
      onChoose={(granted) => void saveSetting(database, "analyticsConsent", granted)}
    />
  )
}

export function AnalyticsConsentModal({ onChoose }: { onChoose: (granted: boolean) => void }) {
  const ref = useRef<HTMLDialogElement>(null)

  useDomEffect(() => {
    ref.current?.showModal()
    ref.current?.focus()
  }, [])

  return (
    <dialog
      ref={ref}
      tabIndex={-1}
      className="ww-consent-dialog"
      onCancel={(e) => {
        e.preventDefault()
        onChoose(false)
      }}
    >
      <Card
        radius={16}
        padding={24}
        style={{
          background: "var(--surface-sheet)",
          boxShadow: "var(--ww-shadow-consent), inset 0 0 0 1px rgba(var(--ink-rgb), 0.06)",
        }}
      >
        <h2
          className="zkm-type-title-sm"
          style={{
            margin: "0 0 8px",
            color: "var(--text-primary)",
            fontFamily: "var(--font-display)",
          }}
        >
          {copy.title}
        </h2>
        <p
          className="zkm-type-body"
          style={{ margin: "0 0 20px", color: "var(--text-secondary)", lineHeight: 1.5 }}
        >
          {ANALYTICS_CONSENT_COPY}
        </p>
        <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
          <PrimaryGradientButton title={copy.accept} onClick={() => onChoose(true)} />
          <PrimaryGradientButton
            title={copy.decline}
            buttonStyle="secondary"
            onClick={() => onChoose(false)}
          />
        </div>
      </Card>
    </dialog>
  )
}
