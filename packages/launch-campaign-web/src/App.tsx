import { ZkMoneyRoot } from "@obsidion/web-ds"
import { SiteHeader } from "./components/SiteHeader"
import { VerifyScreen } from "./components/VerifyScreen"
import { LAUNCH_AT, WAITLIST_COUNT } from "./config"
import { daysUntil } from "./countdown"

export function App() {
  return (
    <ZkMoneyRoot flush className="lc-page">
      <div className="lc-page__glow" aria-hidden="true" />
      <div className="lc-page__content">
        <SiteHeader daysUntilLaunch={daysUntil(LAUNCH_AT)} />
        <VerifyScreen waitlistCount={WAITLIST_COUNT} />
      </div>
    </ZkMoneyRoot>
  )
}
