import type { ReactNode } from "react"
import { GradientText, Icon } from "@obsidion/web-ds"

/**
 * Shared step layout inside the onboarding sheet card: brand header (matching
 * the wallet sidebar wordmark), content column, CTA block pinned to the
 * card's bottom edge.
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
    <div style={{ flex: 1, display: "flex", flexDirection: "column", paddingTop: 8 }}>
      {header && (
        <div
          style={{
            display: "flex",
            flexDirection: "column",
            alignItems: "center",
            gap: 4,
            marginBottom: 24,
          }}
        >
          <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
            <Icon name="lock-shield" size={18} color="#A000FF" />
            <GradientText gradient="brand" size={18} weight={700}>
              zk.money
            </GradientText>
          </div>
          <span className="zkm-type-caption" style={{ color: "var(--text-secondary)" }}>
            Waitlist · Early Access
          </span>
        </div>
      )}
      {children}
      {cta && (
        <div
          style={{
            marginTop: "auto",
            padding: "24px 0 8px",
            display: "flex",
            flexDirection: "column",
            gap: 12,
          }}
        >
          {cta}
        </div>
      )}
    </div>
  )
}
