import { useApp } from "../state/AppContext"
import { youreIn as copy } from "../copy"
import { Frame, GlowBackdrop, UserHeader } from "../components/Chrome"

/** End state ("6 - You're in" frame): the user is off the waitlist. Reachable via ?screen=in. */
export function YoureIn() {
  useApp()
  return (
    <Frame className="lc-in">
      <GlowBackdrop />
      <UserHeader />
      <div className="lc-in__content">
        <p className="lc-queue__label">{copy.positionLabel}</p>
        <h1 className="lc-in__headline">{copy.headline}</h1>
        <p className="lc-mono-green">{copy.subhead}</p>
        <a className="lc-cta lc-cta--gradient lc-in__cta" href="https://zk.money" target="_blank" rel="noreferrer">
          {copy.cta}
        </a>
      </div>
    </Frame>
  )
}
