import { useState, type AnimationEvent } from "react"
import { Icon } from "./Icon"

export type PrivacyView = "mine" | "public"

export interface PrivacyFlipCardProps {
  /** The amount as its owner sees it, without its cents, such as "$1,359". */
  amount: string
  /** Its cents, such as ".15", set smaller after the amount. */
  cents?: string
  /** The owner's view, such as "You see". */
  mineLabel: string
  /** Everyone else's view, such as "The blockchain sees". */
  publicLabel: string
  className?: string
}

/**
 * An amount under a switch between what its owner sees and what the blockchain sees, where the
 * amount blurs. It flips between the two views until someone picks one, and holds the owner's view
 * when the reader asks for reduced motion. A CSS animation paces the flips, so it runs no timer.
 */
export function PrivacyFlipCard({
  amount,
  cents,
  mineLabel,
  publicLabel,
  className,
}: PrivacyFlipCardProps) {
  const [view, setView] = useState<PrivacyView>("mine")
  const [auto, setAuto] = useState(true)
  const flip = (e: AnimationEvent<HTMLDivElement>) => {
    if (e.target !== e.currentTarget) return
    setView((shown) => (shown === "mine" ? "public" : "mine"))
  }
  const option = (value: PrivacyView, label: string, icon: string) => (
    <button
      type="button"
      className="zkm-btn-reset zkm-privacy-flip__view"
      aria-pressed={view === value}
      onClick={() => {
        setAuto(false)
        setView(value)
      }}
    >
      <Icon name={icon} size={18} />
      {label}
    </button>
  )
  return (
    <div
      className={["zkm-privacy-flip", auto && "zkm-privacy-flip--auto", className]
        .filter(Boolean)
        .join(" ")}
      data-view={view}
      onAnimationIteration={auto ? flip : undefined}
    >
      <div className="zkm-privacy-flip__switch" role="group">
        {option("mine", mineLabel, "eye")}
        {option("public", publicLabel, "eye-off")}
      </div>
      <span className="zkm-privacy-flip__amount">
        {amount}
        {cents && <small>{cents}</small>}
      </span>
    </div>
  )
}
