import { useEffect, useState, type CSSProperties } from "react"
import { PrimaryGradientButton } from "@obsidion/web-ds"
import slide1 from "../../../assets/onboarding/slide-1.webp"
import slide2 from "../../../assets/onboarding/slide-2.webp"
import slide3 from "../../../assets/onboarding/slide-3.webp"

const SLIDE_DURATION_MS = 10_000

const slides = (handle: string) => [
  {
    img: slide1,
    title: `You are ${handle}.zk.money`,
    body: "Anyone can now send funds to your @tag, but no one can see the amounts sent or who sent it.",
  },
  {
    img: slide2,
    title: "Only you can move your funds",
    body: "Since zk.money is non-custodial, no one can spend, move, or freeze your funds. Your passkey for logging in syncs across your devices.",
  },
  {
    img: slide3,
    title: "Payments inside zk.money are free",
    body: "No gas and no ETH to hold. The network fee on your payments is covered.",
  },
]

/**
 * Slides advance after ten seconds or with "Next →". The dots also pick a slide directly, so an
 * earlier one can be re-read; picking one stops the timer, which would otherwise pull the reader
 * straight back off the slide they went back for. The final slide waits for "Let's go!", which
 * lands the user on Home.
 *
 * `onStart` fires on the first advance, once, whichever control makes it. A hand-off enters here
 * rather than on a screen of its own, and a passkey prompt needs a tap: leaving the first slide is
 * that tap, so the work it begins runs while the user reads on.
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
  const [autoplay, setAutoplay] = useState(true)
  const all = slides(handle)
  const { img, title, body } = all[index]
  const last = index === all.length - 1

  // Slide 0 never auto-advances: only a tap may carry `onStart`, and the timer has no activation
  // to give it. Past it the timer runs until the reader takes over.
  useEffect(() => {
    if (last || index === 0 || !autoplay) return
    const timer = setTimeout(() => setIndex(index + 1), SLIDE_DURATION_MS)
    return () => clearTimeout(timer)
  }, [index, last, autoplay])

  const goTo = (next: number) => {
    // Leaving the first slide by any control is the activation the hand-off needs; a dot that
    // jumped straight past it would skip the work the first tap is there to begin.
    if (index === 0 && next !== 0) onStart?.()
    setAutoplay(false)
    setIndex(next)
  }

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
          <button
            key={i}
            type="button"
            className={[
              "zkm-btn-reset",
              "ww-carousel__dot",
              i === index ? "ww-carousel__dot--active" : "",
              i < index ? "ww-carousel__dot--complete" : "",
              autoplay ? "" : "ww-carousel__dot--static",
            ]
              .filter(Boolean)
              .join(" ")}
            aria-label={`Slide ${i + 1} of ${all.length}`}
            aria-current={i === index || undefined}
            onClick={() => goTo(i)}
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
