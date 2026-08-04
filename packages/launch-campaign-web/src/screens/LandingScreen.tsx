import type { ReactNode } from "react"
import { Icon, PrimaryGradientButton } from "@obsidion/web-ds"
import { GiftIcon, MessageIcon } from "../components/icons"
import { SiteHeader } from "../components/SiteHeader"
import { BADGE_EARLY_ACCESS, ctaBeforeXLogo, LANDING } from "../copy"
import { useWaitlistStats } from "../mocks/hooks"

const CALLOUT_ICONS: readonly ReactNode[] = [
  <Icon name="at" size={18} />,
  <MessageIcon size={18} />,
  <GiftIcon size={18} />,
]

/** Screen 1: the public landing page. Single state — no closed, loading or error variant. */
export function LandingScreen({ onJoin }: { onJoin: () => void }) {
  const { joinedLast24h } = useWaitlistStats()

  return (
    <>
      <SiteHeader badge={false} />
      <main className="lc-landing">
        <div className="lc-landing__art" aria-hidden="true">
          <span className="lc-landing__blob lc-landing__blob--a" />
          <span className="lc-landing__blob lc-landing__blob--b" />
          <span className="lc-landing__blob lc-landing__blob--c" />
        </div>

        <section className="lc-landing__pitch">
          {/* The dot blinks on a slow loop; the count is a rolling 24-hour window, so it can
              move at any moment rather than stepping once a day. */}
          <p className="lc-landing__badge">
            <span className="lc-landing__badge-dot" aria-hidden="true" />
            <span className="lc-landing__badge-label">{BADGE_EARLY_ACCESS.label}</span>
            <span className="lc-landing__badge-count">
              {joinedLast24h.toLocaleString("en-US")} {LANDING.joinedSuffix}
            </span>
          </p>

          <h1 className="lc-landing__headline">{LANDING.headline}</h1>
          <p className="lc-landing__subhead">{LANDING.subhead}</p>

          <ul className="lc-callouts">
            {LANDING.callouts.map((callout, index) => (
              <li key={callout.title} className="lc-callout">
                <span className="lc-callout__icon">{CALLOUT_ICONS[index]}</span>
                <span className="lc-callout__text">
                  <span className="lc-callout__title">{callout.title}</span>
                  <span className="lc-callout__body">{callout.body}</span>
                </span>
              </li>
            ))}
          </ul>

          <div className="lc-landing__cta">
            <PrimaryGradientButton
              title={ctaBeforeXLogo(LANDING.cta)}
              trailingIcon="x-logo"
              onClick={onJoin}
            />
            <p className="lc-landing__microcopy">
              <Icon name="lock" size={11} />
              {LANDING.microcopy}
            </p>
          </div>
        </section>
      </main>
    </>
  )
}
