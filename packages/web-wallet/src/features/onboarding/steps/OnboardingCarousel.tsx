import { useEffect, useState, type CSSProperties } from "react"
import { PrimaryGradientButton } from "@obsidion/web-ds"
import slide1 from "../../../assets/onboarding/slide-1.webp"
import slide2 from "../../../assets/onboarding/slide-2.webp"
import slide3 from "../../../assets/onboarding/slide-3.webp"

const SLIDE_DURATION_MS = 10_000

const slides = (handle: string) => [
  {
    img: slide1,
    title: `You're ${handle}.zk.money`,
    body: "Anyone can send to your @tag, but no one can see the amount, or who sent it.",
  },
  {
    img: slide2,
    title: "Only you can move your money",
    body: "No one can spend, move, or freeze your funds. A passkey held by your password manager syncs across your devices; a security key keeps the only copy.",
  },
  {
    img: slide3,
    title: "Early access means priority access to new features",
    body: "Shape zk.money and make payments private the default",
  },
]

/**
 * Slides advance after ten seconds or with "Next →". The final slide waits for
 * "Let's go!", which lands the user on Home.
 *
 * `onStart` fires on the first advance, once. A hand-off enters here rather than on a screen of its
 * own, and a passkey prompt needs a tap: that first "Next →" is the tap, so the work it begins runs
 * while the user reads on.
 */
export function OnboardingCarousel({
  handle,
  onDone,
  onStart,
}: {
  handle: string
  onDone: () => void
  onStart?: () => void
}) {
  const [index, setIndex] = useState(0)
  const all = slides(handle)
  const { img, title, body } = all[index]
  const last = index === all.length - 1

  // Only a tap may carry `onStart`: the ten-second timer has no activation to give it.
  useEffect(() => {
    if (last || index === 0) return
    const timer = setTimeout(() => setIndex(index + 1), SLIDE_DURATION_MS)
    return () => clearTimeout(timer)
  }, [index, last])

  return (
    <div className="ww-carousel" data-testid={`onboarding-slide-${index + 1}`}>
      <img className="ww-carousel__art" src={img} alt="" />
      <h1 className="ww-carousel__title">{title}</h1>
      <p className="ww-carousel__body">{body}</p>
      <div
        className="ww-carousel__dots"
        data-testid="carousel-dots"
        style={{ "--carousel-slide-duration": `${SLIDE_DURATION_MS}ms` } as CSSProperties}
      >
        {all.map((_, i) => (
          <span
            key={i}
            className={[
              "ww-carousel__dot",
              i === index ? "ww-carousel__dot--active" : "",
              i < index ? "ww-carousel__dot--complete" : "",
            ]
              .filter(Boolean)
              .join(" ")}
            aria-current={i === index || undefined}
          />
        ))}
      </div>
      <PrimaryGradientButton
        testId="carousel-next"
        title={last ? "Let's go!" : "Next →"}
        style={{ width: 354, maxWidth: "100%" }}
        onClick={() => {
          if (last) return onDone()
          if (index === 0) onStart?.()
          setIndex(index + 1)
        }}
      />
    </div>
  )
}
