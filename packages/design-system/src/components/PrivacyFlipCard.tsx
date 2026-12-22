import { useState, type AnimationEvent } from "react"
import { Icon } from "./Icon"

export type PrivacyView = "mine" | "public"

export interface PrivacyFlipCardProps {
  amount: string
  cents?: string
  mineLabel: string
  publicLabel: string
  className?: string
}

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
