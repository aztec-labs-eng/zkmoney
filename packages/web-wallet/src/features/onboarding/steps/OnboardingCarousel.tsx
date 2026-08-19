import { useState } from "react"
import { Icon, PrimaryGradientButton } from "@obsidion/web-ds"

// Slides 2 and 3 repeat slide 1 on purpose — their final copy is pending from design (ULT-667).
const slideCopy = (handle: string) => ({
  title: "Your @tag is public, but your money is not",
  body: `Anyone can send to @${handle}.zk.money, but no one can see the amount, or who sent it.`,
})
const SLIDE_COUNT = 3

/**
 * Post-signup onboarding carousel (ULT-667): three full-bleed slides advancing
 * with "Next →" and finishing with "Let's go!", which lands the user on Home.
 */
export function OnboardingCarousel({ handle, onDone }: { handle: string; onDone: () => void }) {
  const [index, setIndex] = useState(0)
  const { title, body } = slideCopy(handle)
  const last = index === SLIDE_COUNT - 1
  return (
    <div className="ww-carousel" data-testid={`onboarding-slide-${index + 1}`}>
      <div className="ww-carousel__art" aria-hidden>
        <Icon name="lock-shield" size={72} color="#fff" />
      </div>
      <h1 className="ww-carousel__title">{title}</h1>
      <p className="ww-carousel__body">{body}</p>
      <div className="ww-carousel__dots" data-testid="carousel-dots">
        {Array.from({ length: SLIDE_COUNT }, (_, i) => (
          <span
            key={i}
            className={["ww-carousel__dot", i === index ? "ww-carousel__dot--active" : ""]
              .filter(Boolean)
              .join(" ")}
            aria-current={i === index || undefined}
          />
        ))}
      </div>
      <PrimaryGradientButton
        title={last ? "Let's go!" : "Next →"}
        style={{ width: 280 }}
        onClick={() => (last ? onDone() : setIndex(index + 1))}
      />
    </div>
  )
}
