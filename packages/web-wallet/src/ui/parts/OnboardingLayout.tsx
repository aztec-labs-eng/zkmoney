import type { ReactNode } from "react"
import { Outlet } from "react-router-dom"
import { AuroraBackground, GradientText, Icon } from "@obsidion/web-ds"
import brandCopy from "./brand/brand.copy"
import "../shell/shell.css"

export function OnboardingLayout({ children }: { children?: ReactNode }) {
  return (
    <div className="ww-onboard">
      <div className="ww-onboard__brand">
        <AuroraBackground style={{ position: "absolute", inset: 0 }} />
        <div className="ww-onboard__brand-row">
          <Icon name="lock-shield" size={20} color="var(--accent-indigo)" />
          <GradientText gradient="brand" size={18} weight={700}>
            {brandCopy.name}
          </GradientText>
        </div>
      </div>
      <div className="ww-onboard__pane">
        <AuroraBackground style={{ position: "absolute", inset: 0 }} />
        <div className="ww-onboard-card">{children ?? <Outlet />}</div>
      </div>
    </div>
  )
}
