import type { ReactNode } from "react"
import { AuroraBackground, GradientText, Icon } from "@obsidion/web-ds"

/**
 * Full-bleed invitation frame (ULT-667): aurora gradient canvas, top bar with
 * the wordmark and the early-access pill, centered content. The modal steps of
 * the signup flow render over it.
 */
export function InvitationChrome({
  topBar = true,
  children,
}: {
  /** The onboarding carousel hides the bar (its frames carry only the gradient). */
  topBar?: boolean
  children: ReactNode
}) {
  return (
    <div className="ww-invite">
      <AuroraBackground style={{ position: "absolute", inset: 0 }} />
      {topBar && (
        <header className="ww-invite__topbar">
          <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
            <Icon name="lock-shield" size={20} color="#A000FF" />
            <GradientText gradient="brand" size={18} weight={700}>
              zk.money preview randy
            </GradientText>
          </div>
          <span className="ww-invite__pill" data-testid="early-access-pill">
            EARLY ACCESS
            <span className="ww-invite__pill-open">OPEN</span>
          </span>
        </header>
      )}
      <div className="ww-invite__center">{children}</div>
    </div>
  )
}
