import { formatUnits } from "viem"
import { DEFAULT_DECIMALS } from "@obsidion/core/constants"
import { fmt } from "../../../lib/fmt"
import { tokenAmount } from "../../../ui/format"
import type { SpeedChoice, SpeedOutcome } from "../speedChoice"
import {
  FASTER_WITHDRAWAL_CHECKING,
  FASTER_WITHDRAWAL_SETTLED_NOTE,
  etaLabel,
} from "../WithdrawalSpeedPicker"
import type { WithdrawalSpeed } from "../WithdrawalSpeedPicker"
import copy from "./WithdrawFlow.copy"
import styles from "./WithdrawFlow.module.css"

interface Card {
  id: WithdrawalSpeed
  title: string
  detail?: string
  /** Why the card is off, under its detail. */
  note?: string
  disabled?: boolean
}

/**
 * Fast and Standard as two radio cards, Fast first, rendered in every state so the step keeps its
 * height. Both are off while the first offer loads; without an offer Fast is off and Standard is
 * chosen; a tip that cannot be paid leaves Fast off, saying why under its tip.
 */
export function SpeedCards({ choice, outcome }: { choice: SpeedChoice; outcome: SpeedOutcome }) {
  const { offer, loading, settled } = choice
  const eta = (seconds: number) => fmt(copy.speed.eta, { eta: etaLabel(seconds) })
  const standardEta = choice.eta && eta(choice.eta.standardSeconds)
  let cards: Card[]
  let selected: WithdrawalSpeed | undefined
  if (!offer && loading) {
    cards = [
      { id: "faster", title: copy.speed.fast, detail: FASTER_WITHDRAWAL_CHECKING, disabled: true },
      {
        id: "standard",
        title: copy.speed.standard,
        detail: standardEta ?? FASTER_WITHDRAWAL_CHECKING,
        disabled: true,
      },
    ]
  } else if (!offer) {
    cards = [
      { id: "faster", title: copy.speed.fast, detail: copy.speed.unavailable, disabled: true },
      { id: "standard", title: copy.speed.standard, detail: standardEta },
    ]
    selected = "standard"
  } else {
    cards = [
      {
        id: "faster",
        title: copy.speed.fast,
        detail: settled
          ? eta(offer.tippedEtaSeconds)
          : fmt(copy.speed.fastDetail, {
              eta: etaLabel(offer.tippedEtaSeconds),
              tip: tokenAmount(formatUnits(offer.proverTip, DEFAULT_DECIMALS)),
            }),
        note: outcome.blocked,
        disabled: settled || !!outcome.blocked,
      },
      {
        id: "standard",
        title: copy.speed.standard,
        detail: eta(offer.standardEtaSeconds),
        disabled: settled,
      },
    ]
    selected = settled ? "faster" : choice.speed
  }
  return (
    <div className={styles.speeds} role="radiogroup" aria-label={copy.speed.label}>
      {cards.map((card) => (
        <SpeedCard
          key={card.id}
          card={card}
          checked={card.id === selected}
          onPick={card.disabled ? undefined : () => choice.setSpeed(card.id)}
        />
      ))}
      {offer && settled && (
        <small className={styles.speedNote}>{FASTER_WITHDRAWAL_SETTLED_NOTE}</small>
      )}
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
        <small>{card.detail ?? "\u00a0"}</small>
        {card.note && <small>{card.note}</small>}
      </span>
      <span className={styles.radio} aria-hidden />
    </button>
  )
}
