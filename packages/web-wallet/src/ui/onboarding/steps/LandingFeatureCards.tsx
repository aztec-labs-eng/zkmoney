import { useState } from "react"
import arrow from "../../../assets/onboarding/landing-arrow.svg"
import savingsArt from "../../../assets/onboarding/landing-savings.webp"
import withdrawArt from "../../../assets/onboarding/landing-withdraw.webp"
import chainsArt from "../../../assets/onboarding/landing-withdraw-chains.webp"
import paylinksArt from "../../../assets/onboarding/landing-paylinks.webp"
import { apyPercent } from "@obsidion/wallet-features/flows/savings/apyPercent"
import { useStore } from "@obsidion/front-core/react"
import type { LandingRate } from "@obsidion/front-core"
import { useDomEffect } from "../../parts/useDomEffect"

const CARDS: {
  eyebrow: string
  title: string
  body?: string
  art: { src: string; width: number; alt?: string }[]
  gap?: number
}[] = [
  {
    eyebrow: "SAVINGS",
    title: "Daily rewards",
    body: "Rewards tick into your balance every day. Move money back to your spending account any time.",
    art: [{ src: savingsArt, width: 417 }],
  },
  {
    eyebrow: "WITHDRAW",
    title: "Privately",
    art: [
      { src: withdrawArt, width: 356 },
      {
        src: chainsArt,
        width: 194,
        alt: "21 available chains, including Ethereum, Arbitrum, Optimism, Hyperliquid, Solana and Arc",
      },
    ],
  },
  {
    eyebrow: "RECEIVE",
    title: "Paylinks",
    body: "A link, a QR code or your @tag. Anyone can pay you without ever seeing an address.",
    art: [{ src: paylinksArt, width: 299 }],
    gap: 24,
  },
]

const cardsShown = () =>
  typeof matchMedia !== "function" || matchMedia("(min-width: 960px)").matches

export function useLandingRate(landing: LandingRate): { ready: boolean; apy: bigint | undefined } {
  const rate = useStore(landing)
  const [waits] = useState(cardsShown)
  const settled = rate.status === "ready" ? rate.value : undefined
  return { ready: !!settled || !waits, apy: settled?.rate }
}

export function LandingFeatureCards({ apy }: { apy: bigint | undefined }) {
  const [pos, setPos] = useState(0)
  const [paused, setPaused] = useState(false)
  const index = mod(pos)
  const go = (step: number) => setPos((p) => p + step)
  const zoom = useFitZoom()
  const cards =
    apy === undefined
      ? CARDS
      : CARDS.map((c) =>
          c.eyebrow === "SAVINGS"
            ? { ...c, eyebrow: "SAVINGS UP TO", title: `${apyPercent(apy)} APY` }
            : c,
        )

  return (
    <div
      className="ww-landing-cards"
      style={{ zoom }}
      role="region"
      aria-roledescription="carousel"
      aria-label="Features"
      onMouseEnter={() => setPaused(true)}
      onMouseLeave={() => setPaused(false)}
      onFocus={() => setPaused(true)}
      onBlur={() => setPaused(false)}
    >
      {[-2, -1, 0, 1, 2].map((offset) => {
        const at = pos + offset
        const card = cards[mod(at)]
        return (
          <div
            key={at}
            className="ww-landing-card"
            aria-hidden={offset !== 0}
            style={{ transform: `translateY(calc(${offset} * (100% + 40px)))`, gap: card.gap }}
          >
            <div className="ww-landing-card__head">
              <span className="ww-landing-card__eyebrow">{card.eyebrow}</span>
              <span className="ww-landing-card__title">{card.title}</span>
              {card.body && <span className="ww-landing-card__body">{card.body}</span>}
            </div>
            {card.art.map((a) => (
              <img key={a.src} src={a.src} alt={a.alt ?? ""} width={a.width} />
            ))}
          </div>
        )
      })}
      <div className="ww-landing-cards__nav">
        <button
          type="button"
          className="zkm-btn-reset ww-landing-cards__arrow"
          aria-label="Previous feature"
          onClick={() => go(-1)}
        >
          <img src={arrow} alt="" width={16} height={16} style={{ transform: "rotate(90deg)" }} />
        </button>
        {CARDS.map((_, i) => (
          <span
            key={i}
            aria-hidden
            className={`ww-landing-cards__seg${i === index ? " is-active" : ""}`}
          >
            {i === index && (
              <span
                key={pos}
                className="ww-landing-cards__fill"
                style={{ animationPlayState: paused ? "paused" : "running" }}
                onAnimationEnd={() => go(1)}
              />
            )}
          </span>
        ))}
        <button
          type="button"
          className="zkm-btn-reset ww-landing-cards__arrow"
          aria-label="Next feature"
          onClick={() => go(1)}
        >
          <img src={arrow} alt="" width={16} height={16} style={{ transform: "rotate(-90deg)" }} />
        </button>
      </div>
    </div>
  )
}

const mod = (n: number) => ((n % CARDS.length) + CARDS.length) % CARDS.length

const LANDING_CHROME_HEIGHT = 204

function useFitZoom() {
  const fit = () =>
    Math.min((window.innerHeight - LANDING_CHROME_HEIGHT) / 577, (window.innerWidth * 0.45) / 549)
  const [zoom, setZoom] = useState(fit)
  useDomEffect(() => {
    const onResize = () => setZoom(fit())
    window.addEventListener("resize", onResize)
    return () => window.removeEventListener("resize", onResize)
  }, [])
  return zoom
}
