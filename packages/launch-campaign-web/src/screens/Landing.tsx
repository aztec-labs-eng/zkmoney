import { useEffect, useState } from "react"
import coinsHero from "../assets/coins-hero.png"
import iconFeatureAt from "../assets/icon-feature-at.svg"
import iconFeatureLock from "../assets/icon-feature-lock.svg"
import iconRowShare from "../assets/icon-row-share.svg"
import { Backdrop, GradientButton, LandingHeader } from "../components/Chrome"
import { Spinner } from "../components/Modal"
import { arrivedViaInvite } from "../invites"
import { pingOncePerVisit } from "../lib/metrics"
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
  // "direct" until traffic-source capture lands (ULT-775 supplies the channel vocabulary).
  useEffect(() => {
    pingOncePerVisit("campaign_landing_view", {
      source: "direct",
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
          <div className="lcw-landing__badge">
            <span className="lcw-landing__badge-early">
              <svg
                xmlns="http://www.w3.org/2000/svg"
                width="12"
                height="12"
                viewBox="0 0 12 12"
                fill="none"
                aria-hidden
              >
                <path
                  d="M9.5 5H10C10.2761 5 10.5 5.22385 10.5 5.5V10.5C10.5 10.7761 10.2761 11 10 11H2C1.72386 11 1.5 10.7761 1.5 10.5V5.5C1.5 5.22385 1.72386 5 2 5H2.5V4.5C2.5 2.56701 4.06701 1 6 1C7.933 1 9.5 2.56701 9.5 4.5V5ZM2.5 6V10H9.5V6H2.5ZM5.5 7H6.5V9H5.5V7ZM8.5 5V4.5C8.5 3.11929 7.3807 2 6 2C4.61929 2 3.5 3.11929 3.5 4.5V5H8.5Z"
                  fill="white"
                />
              </svg>
              Early access
            </span>
            <span className="lcw-landing__badge-count">
              ✓ {stats.joined24h.toLocaleString("en-US")} joined in the last 24 hours
            </span>
          </div>
          <h1 className="lcw-landing__headline">Private payments on Ethereum</h1>
          <p className="lcw-landing__subhead">
            Send and receive funds onchain without getting exposed.
          </p>
          <div className="lcw-landing__cta">
            <GradientButton onClick={() => setPicking(true)}>Pick your name</GradientButton>
            <p className="lcw-landing__microcopy">No email or social account needed</p>
          </div>
        </div>
        <div className="lcw-landing__info">
          <FeatureCallout
            icon={<img src={iconFeatureAt} alt="" width={14} height={14} />}
            title="Claim your @tag"
            text="Pick any name for your payment address"
          />
          <span className="lcw-landing__divider" />
          <FeatureCallout
            icon={<img src={iconRowShare} alt="" width={14} height={14} />}
            title="Jump the queue"
            text="Share your tag or invite friends to move up the waitlist"
          />
          <span className="lcw-landing__divider" />
          <FeatureCallout
            icon={<img src={iconFeatureLock} alt="" width={14} height={14} />}
            title="Early access"
            text="Verify as a past zk.money user to unlock free early access"
          />
        </div>
      </main>
      {picking && <Register onClose={() => setPicking(false)} />}
    </div>
  )
}
