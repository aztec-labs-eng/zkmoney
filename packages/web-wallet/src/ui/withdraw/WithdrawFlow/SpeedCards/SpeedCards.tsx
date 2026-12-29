import { formatUnits } from "viem"
import { DEFAULT_DECIMALS } from "@obsidion/core/constants"
import { usdFigure } from "../../../parts/format"
import type {
  SpeedChoice,
  SpeedOutcome,
} from "@obsidion/wallet-features/flows/withdraw/useSpeedChoice"
import {
  selectSpeedCards,
  type SpeedCard as Card,
} from "@obsidion/wallet-features/withdraw/speedCards"
import styles from "./SpeedCards.module.css"

/**
 * Fast and Standard as two radio cards, Fast first, rendered in every state so the step keeps its
 * height. Both are off while the first offer loads; without an offer Fast is off and Standard is
 * chosen; a tip that cannot be paid leaves Fast off, saying why under its tip.
 */
export function SpeedCards({ choice, outcome }: { choice: SpeedChoice; outcome: SpeedOutcome }) {
  const { offer, loading, settled } = choice
  const view = selectSpeedCards({
    loading,
    selected: choice.speed,
    settled,
    blocked: outcome.blocked,
    standardEtaSeconds: offer?.standardEtaSeconds ?? choice.eta?.standardSeconds,
    fasterEtaSeconds: offer?.tippedEtaSeconds,
    tipLabel: offer ? usdFigure(formatUnits(offer.proverTip, DEFAULT_DECIMALS)) : undefined,
  })
  return (
    <div className={styles.speeds} role="radiogroup" aria-label={view.label}>
      {view.cards.map((card) => (
        <SpeedCard
          key={card.id}
          card={card}
          checked={card.id === view.selected}
          onPick={card.disabled ? undefined : () => choice.setSpeed(card.id)}
        />
      ))}
      {view.settledNote && <small className={styles.speedNote}>{view.settledNote}</small>}
    </div>
  )
}

function SpeedCard({
  card,
  checked,
  onPick,
}: {
  card: Card
  checked: boolean
  onPick?: () => void
}) {
  const lines = [card.eta, card.detail].filter((line): line is string => line !== undefined)
  return (
    <button
      type="button"
      role="radio"
      aria-checked={checked}
      className={`zkm-btn-reset ${styles.speed}`}
      data-testid={card.id === "faster" ? "withdraw-speed-fast" : "withdraw-speed-standard"}
      disabled={card.disabled || !onPick}
      onClick={onPick}
    >
      <span className={styles.speedText}>
        <b>{card.title}</b>
        {lines.map((line) => (
          <small key={line}>{line}</small>
        ))}
        {/* Every state keeps two lines, so the card's height never moves as the offer loads. */}
        {lines.length < 2 && <small aria-hidden>{"\u00a0"}</small>}
        {card.note && <small>{card.note}</small>}
      </span>
      <span className={[styles.radio, "zkm-radio"].join(" ")} aria-hidden />
    </button>
  )
}
