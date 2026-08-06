import { useState } from "react"
import coinsHero from "../assets/coins-hero.png"
import iconFeatureAt from "../assets/icon-feature-at.svg"
import iconFeatureLock from "../assets/icon-feature-lock.svg"
import iconFeatureX from "../assets/icon-feature-x.svg"
import { Backdrop, GradientButton, LandingHeader, XGlyph } from "../components/Chrome"
import { joinWithX } from "../mocks"
import { useApp } from "../state/app"
import { useQueueStats } from "../state/useQueueStats"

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
  const { join } = useApp()
  const stats = useQueueStats()
  const [joining, setJoining] = useState(false)
  const [joinFailed, setJoinFailed] = useState(false)

  // Integration point: this becomes a redirect into X's native OAuth flow; the mock resolves with
  // the joined user after a short delay. Join only fires on a confirmed session; a cancelled OAuth
  // or network failure surfaces a retryable error.
  const onJoin = async () => {
    if (joining) return
    setJoining(true)
    setJoinFailed(false)
    try {
      join(await joinWithX())
    } catch {
      setJoinFailed(true)
    } finally {
      setJoining(false)
    }
  }

  return (
    <div className="lcw-screen lcw-landing">
      <Backdrop />
      <img className="lcw-landing__coins" src={coinsHero} alt="" />
      <LandingHeader />
      <main className="lcw-landing__content">
        <div className="lcw-landing__text">
          <div className="lcw-landing__badge">
            <span className="lcw-landing__badge-early">
              <svg width="12" height="12" viewBox="0 0 24 24" fill="currentColor" aria-hidden>
                <path d="M19 10h1a1 1 0 0 1 1 1v10a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1V11a1 1 0 0 1 1-1h1V9a7 7 0 1 1 14 0v1ZM17 10V9A5 5 0 0 0 7 9v1h10Zm-6 4v4h2v-4h-2Z" />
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
            <GradientButton onClick={onJoin} disabled={joining}>
              Join waitlist with <XGlyph />
            </GradientButton>
            <p className="lcw-landing__microcopy">
              We only collect your X handle and no other data
            </p>
            {joinFailed && (
              <p className="lcw-field__error">Joining didn&rsquo;t go through. Try again.</p>
            )}
          </div>
        </div>
      </main>
      <div className="lcw-landing__info">
        <FeatureCallout
          icon={<img src={iconFeatureX} alt="" width={14} height={14} />}
          title="Claim your @tag"
          text="Your X handle becomes your payment address"
        />
        <span className="lcw-landing__divider" />
        <FeatureCallout
          icon={<img src={iconFeatureAt} alt="" width={14} height={14} />}
          title="Jump the queue"
          text="Share your tag or invite friends to move up the waitlist"
        />
        <span className="lcw-landing__divider" />
        <FeatureCallout
          icon={<img src={iconFeatureLock} alt="" width={14} height={14} />}
          title="Early access"
          text="Verify as a past zk.money user to unlock early access"
        />
      </div>
    </div>
  )
}
