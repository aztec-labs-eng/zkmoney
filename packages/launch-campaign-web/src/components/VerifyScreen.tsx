import type { ReactNode } from "react"
import { Icon, PrimaryGradientButton } from "@obsidion/web-ds"
import { GiftIcon, MessageIcon } from "./icons"
import { StepCard } from "./StepCard"

const STEPS: { icon: ReactNode; title: string; body: string }[] = [
  {
    icon: <Icon name="x-logo" size={19} />,
    title: "1. Verify with X",
    body: "Connect your X account to join the waitlist and verify your identity.",
  },
  {
    icon: <MessageIcon />,
    title: "2. Share your public @tag",
    body: "Repost",
  },
  {
    icon: <GiftIcon />,
    title: "3. Unlock early access",
    body: "Prove you're an Aztec contributor or refer friends to jump the queue.",
  },
]

export interface VerifyScreenProps {
  /** Signups shown under the CTA. */
  waitlistCount: number
  /** Starts the X verification flow. */
  onJoin?: () => void
}

/** Landing screen: waitlist pitch, the three queue-jumping steps, and the X CTA. */
export function VerifyScreen({ waitlistCount, onJoin }: VerifyScreenProps) {
  return (
    <main className="lc-main">
      <section className="lc-hero">
        <p className="lc-hero__eyebrow">Join the waitlist</p>
        <h1 className="lc-hero__title">Get early access to private payments on Ethereum</h1>
        <p className="lc-hero__subtitle">
          Join the zk.money waitlist with X. Your handle will serve as your private payment address.
          Complete tasks to jump the queue and gain early access.
        </p>
      </section>

      <ul className="lc-steps">
        {STEPS.map((step) => (
          <li key={step.title} className="lc-steps__item">
            <StepCard {...step} />
          </li>
        ))}
      </ul>

      <div className="lc-cta">
        <div className="lc-cta__button">
          <PrimaryGradientButton
            title="Join waitlist with"
            trailingIcon="x-logo"
            onClick={onJoin}
          />
        </div>
        <p className="lc-cta__joined">
          <Icon name="check" size={12} />
          {waitlistCount.toLocaleString("en-US")} people joined the waitlist
        </p>
      </div>
    </main>
  )
}
