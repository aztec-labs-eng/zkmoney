import { useEffect, useState } from "react"
import { useApp } from "../state/AppContext"
import { api } from "../mocks"
import { landing } from "../copy"
import { BrandHeader, Frame, GlowBackdrop } from "../components/Chrome"
import heroCoins from "../assets/hero-coins.webp"
import lockLine from "../assets/icons/lock-line.svg"
import xLogo from "../assets/icons/x-logo.svg"
import atSign from "../assets/icons/at-sign.svg"

export function Landing() {
  const app = useApp()
  const [stats, setStats] = useState(api.getLandingStats())
  const [joining, setJoining] = useState(false)
  useEffect(() => api.subscribeLandingStats(setStats), [])

  const join = async () => {
    if (joining) return
    setJoining(true)
    try {
      // Real flow: native X OAuth redirect (no custom modal). Mock resolves with the test user.
      await app.join()
    } finally {
      setJoining(false)
    }
  }

  const calloutIcons = [xLogo, atSign, lockLine]
  return (
    <Frame className="lc-landing">
      <GlowBackdrop opacity={1} />
      <img className="lc-landing__coins" src={heroCoins} alt="" />
      <BrandHeader />
      <div className="lc-landing__text">
        <div className="lc-landing__badge">
          <span className="lc-landing__badge-label">
            <img src={lockLine} alt="" width={12} height={12} />
            {landing.badgeLabel}
          </span>
          <span className="lc-landing__badge-counter">
            {landing.joinedCounter(stats.joinedLast24h.toLocaleString("en-US"))}
          </span>
        </div>
        <h1 className="lc-landing__headline">{landing.headline}</h1>
        <p className="lc-landing__subhead">{landing.subhead}</p>
        <div className="lc-landing__cta-wrap">
          <button type="button" className="lc-cta lc-cta--gradient lc-landing__cta" onClick={join} disabled={joining}>
            {landing.cta}
            <img src={xLogo} alt="X" width={24} height={24} />
          </button>
          <p className="lc-landing__microcopy">{landing.microcopy}</p>
        </div>
      </div>
      <div className="lc-landing__info">
        {landing.callouts.map((c, i) => (
          <div className="lc-landing__callout" key={c.title}>
            <span className="lc-landing__callout-icon">
              <img src={calloutIcons[i]} alt="" width={13} height={13} />
            </span>
            <span className="lc-landing__callout-text">
              <strong>{c.title}</strong>
              <span>{c.body}</span>
            </span>
          </div>
        ))}
      </div>
    </Frame>
  )
}
