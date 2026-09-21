import { useEffect, useState } from "react"
import coinsHero from "../assets/coins-hero.webp"
import iconFeatureAt from "../assets/icon-feature-at.svg"
import iconUserShared from "../assets/icon-user-shared.svg"
import iconWalletLine from "../assets/icon-wallet-line.svg"
import { Backdrop, GradientButton, LandingHeader } from "../components/Chrome"
import { Spinner } from "../components/Modal"
import { arrivedViaInvite } from "../invites"
import { FREE_TAG_WINDOW_DAYS } from "../registration/handoff"
import { depositDollars } from "../registration/registrationFee"
import { pingOncePerVisit } from "../lib/metrics"
import { trafficSource } from "../lib/trafficSource"
import { Register } from "./Register"
import { useQueueStats } from "../state/useQueueStats"

/** Shown while the boot session check (state/app.tsx) confirms a restored session. */
export function SigningIn() {
  return (
    <div className="lcw-screen lcw-landing">
      <Backdrop />
      <LandingHeader />
      <div className="lcw-signing-in">
        <Spinner size={40} />
        <p>Signing you in&hellip;</p>
      </div>
    </div>
  )
}

function FeatureCallout({
  icon,
  title,
  text,
}: {
  icon: React.ReactNode
  title: string
  text: string
}) {
  return (
    <div className="lcw-landing__feature">
      <span className="lcw-landing__feature-icon">{icon}</span>
      <span className="lcw-landing__feature-text">
        <b>{title}</b>
        <span>{text}</span>
      </span>
    </div>
  )
}

export function Landing() {
  const stats = useQueueStats()
  const [picking, setPicking] = useState(false)
  const deposit = depositDollars()
  useEffect(() => {
    pingOncePerVisit("campaign_landing_view", {
      source: trafficSource(),
      page: arrivedViaInvite() ? "invite" : "landing",
    })
  }, [])

  return (
    <div className="lcw-screen lcw-landing">
      <Backdrop />
      <img className="lcw-landing__coins" src={coinsHero} alt="" />
      <LandingHeader />
      <main className="lcw-landing__content">
        <div className="lcw-landing__text">
          <p className="lcw-landing__badge">
            ✓ {stats.joined24h.toLocaleString("en-US")} joined in the last 24 hours
          </p>
          <h1 className="lcw-landing__headline">Your money, private by default</h1>
          <p className="lcw-landing__subhead">
            What you do with your money is your business.
          </p>
          <div className="lcw-landing__cta">
            <GradientButton onClick={() => setPicking(true)}>Reserve your tag</GradientButton>
            <p className="lcw-landing__microcopy">Reserved for {FREE_TAG_WINDOW_DAYS} days.</p>
          </div>
        </div>
        <div className="lcw-landing__info">
          <FeatureCallout
            icon={<img src={iconFeatureAt} alt="" width={14} height={14} />}
            title="Pick your @tag"
            text="Send and receive as name.zk.money, no 0x addresses."
          />
          <span className="lcw-landing__divider" />
          <FeatureCallout
            icon={<img src={iconUserShared} alt="" width={14} height={14} />}
            title="Earn it free"
            text="Invite 3 friends, or verify as a past zk.money user."
          />
          {deposit !== null && (
            <>
              <span className="lcw-landing__divider" />
              <FeatureCallout
                icon={<img src={iconWalletLine} alt="" width={14} height={14} />}
                title="Instant access"
                text={`Get in today for ${deposit}.`}
              />
            </>
          )}
        </div>
        <p className="lcw-landing__terms">
          <a href="/terms">TERMS AND CONDITIONS</a>
          <a href="/privacy">PRIVACY POLICY</a>
        </p>
      </main>
      {picking && <Register onClose={() => setPicking(false)} />}
    </div>
  )
}
