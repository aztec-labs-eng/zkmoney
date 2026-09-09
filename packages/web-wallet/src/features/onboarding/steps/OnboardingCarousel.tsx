import { useState } from "react"
import { PrimaryGradientButton } from "@obsidion/web-ds"
import slide1 from "../../../assets/onboarding/slide-1.webp"
import slide2 from "../../../assets/onboarding/slide-2.webp"
import slide3 from "../../../assets/onboarding/slide-3.webp"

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
 * Post-signup onboarding carousel (ULT-667): three full-bleed slides advancing
 * with "Next →" and finishing with "Let's go!", which lands the user on Home.
 */
export function OnboardingCarousel({ handle, onDone }: { handle: string; onDone: () => void }) {
  const [index, setIndex] = useState(0)
  const all = slides(handle)
  const { img, title, body } = all[index]
  const last = index === all.length - 1
  return (
    <div className="ww-carousel" data-testid={`onboarding-slide-${index + 1}`}>
      <img className="ww-carousel__art" src={img} alt="" />
      <h1 className="ww-carousel__title">{title}</h1>
      <p className="ww-carousel__body">{body}</p>
      <div className="ww-carousel__dots" data-testid="carousel-dots">
        {all.map((_, i) => (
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
        style={{ width: 354, maxWidth: "100%" }}
        onClick={() => (last ? onDone() : setIndex(index + 1))}
      />
    </div>
  )
}
