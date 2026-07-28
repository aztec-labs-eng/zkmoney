import type { ReactNode } from "react"
import { TitleGradientText } from "@obsidion/web-ds"

/**
 * Shared step layout: optional centered brand header, content column, CTA
 * block pinned to the bottom (the Figma button_wrapper).
 */
export function OnboardingFrame({
  header = true,
  children,
  cta,
}: {
  header?: boolean
  children: ReactNode
  cta?: ReactNode
}) {
  return (
    <div style={{ flex: 1, display: "flex", flexDirection: "column", paddingTop: 24 }}>
      {header && (
        <div style={{ textAlign: "center", marginBottom: 24 }}>
          <TitleGradientText size={24} weight={700}>
            zk.money
          </TitleGradientText>
          <div style={{ color: "var(--text-secondary)", fontSize: 12, marginTop: 2 }}>
            Waitlist · Early Access
          </div>
        </div>
      )}
      {children}
      {cta && (
        <div
          style={{ marginTop: "auto", padding: "24px 0", display: "flex", flexDirection: "column", gap: 12 }}
        >
          {cta}
        </div>
      )}
    </div>
  )
}
