import { useEffect, useState } from "react"
import coinsHero from "../assets/coins-hero.png"
import iconFeatureAt from "../assets/icon-feature-at.svg"
import iconFeatureLock from "../assets/icon-feature-lock.svg"
import iconFeatureX from "../assets/icon-feature-x.svg"
import { startSignInWithX } from "../auth"
import { Backdrop, GradientButton, LandingHeader, XGlyph } from "../components/Chrome"
import { Spinner } from "../components/Modal"
import { useQueueStats } from "../state/useQueueStats"

/** Return leg from X OAuth: shown instead of the landing page while the boot
 * session check confirms the new session (state/app.tsx). */
export function SigningIn() {
  return (
    <div className="lcw-screen lcw-landing">
      <Backdrop />
      <LandingHeader />
      <div className="lcw-signing-in">
        <Spinner size={40} />
        <p>Signing you in with X&hellip;</p>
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
  const [joining, setJoining] = useState(false)
  // A cancelled or failed OAuth attempt returns to /?join-error=1 (the
  // errorCallbackURL passed at sign-in); surface it as the retryable error.
  const [joinFailed, setJoinFailed] = useState(
    () => new URLSearchParams(window.location.search).has("join-error"),
  )

  useEffect(() => {
    if (!new URLSearchParams(window.location.search).has("join-error")) return
    const url = new URL(window.location.href)
    url.searchParams.delete("join-error")
    window.history.replaceState(null, "", url)
  }, [])

  // Redirects into X's OAuth flow; the return leg lands on "/" where the app
  // boot session check (state/app.tsx) completes the join. On success the
  // page navigates away, so `joining` stays set until unload.
  const onJoin = async () => {
    if (joining) return
    setJoining(true)
    setJoinFailed(false)
    try {
      await startSignInWithX()
    } catch {
      setJoinFailed(true)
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
      </main>
    </div>
  )
}
