/** View model for the Fast and Standard withdrawal speed cards shared by web and mobile. */
import { fmt } from "../fmt"
import { etaLabel, type WithdrawalSpeed } from "./withdrawalSpeed"
import speedCopy from "./WithdrawalSpeedPicker.copy"
import cardsCopy from "./WithdrawFlow/SpeedCards/SpeedCards.copy"

export interface SpeedCard {
  id: WithdrawalSpeed
  title: string
  /** First detail line: the ETA, or a checking / unavailable label. */
  eta?: string
  /** Second detail line: the tip or "once confirmed". */
  detail?: string
  /** Spoken ETA phrase ("About 40 min once confirmed"), for screen readers. */
  spokenEta?: string
  /** Why this card is disabled, when Fast cannot be afforded. */
  note?: string
  disabled: boolean
}

export interface SpeedCardsView {
  label: string
  cards: readonly [SpeedCard, SpeedCard]
  selected: WithdrawalSpeed | undefined
  /** Footnote when the epoch is already fast enough that no tip is needed. */
  settledNote?: string
  /** Footnote when Fast is refused because the amount or balance cannot cover the tip. */
  blockedNote?: string
}

/**
 * Builds the Fast and Standard radio cards, Fast first, across every offer state so the view keeps
 * a stable height while the first quote loads.
 */
export function selectSpeedCards({
  loading,
  selected,
  settled,
  blocked,
  standardEtaSeconds,
  fasterEtaSeconds,
  tipLabel,
}: {
  loading: boolean
  selected: WithdrawalSpeed | undefined
  settled: boolean
  /** Copy explaining why Fast is disabled, when refused. */
  blocked?: string
  standardEtaSeconds?: number
  /** Fast exit ETA in seconds from now; present whenever an offer stands. */
  fasterEtaSeconds?: number
  /** Formatted prover tip (for example "$0.50"), shown when an unsettled offer stands. */
  tipLabel?: string
}): SpeedCardsView {
  const standardEta = standardEtaSeconds !== undefined ? etaLabel(standardEtaSeconds) : undefined
  const standardSpoken = standardEta ? fmt(speedCopy.eta, { eta: standardEta }) : undefined
  if (fasterEtaSeconds === undefined && loading) {
    return {
      label: cardsCopy.label,
      cards: [
        {
          id: "faster",
          title: cardsCopy.fast,
          eta: speedCopy.checking,
          disabled: true,
        },
        {
          id: "standard",
          title: cardsCopy.standard,
          eta: standardEta ?? speedCopy.checking,
          detail: standardEta ? cardsCopy.onceConfirmed : undefined,
          spokenEta: standardSpoken,
          disabled: true,
        },
      ],
      selected: undefined,
    }
  }
  if (fasterEtaSeconds === undefined) {
    return {
      label: cardsCopy.label,
      cards: [
        {
          id: "faster",
          title: cardsCopy.fast,
          eta: cardsCopy.unavailable,
          disabled: true,
        },
        {
          id: "standard",
          title: cardsCopy.standard,
          eta: standardEta,
          detail: standardEta ? cardsCopy.onceConfirmed : undefined,
          spokenEta: standardSpoken,
          disabled: false,
        },
      ],
      selected: "standard",
    }
  }
  const fastEta = etaLabel(fasterEtaSeconds)
  const fastTip = !settled && tipLabel ? fmt(cardsCopy.tip, { tip: tipLabel }) : undefined
  const refusal = settled ? undefined : blocked
  return {
    label: cardsCopy.label,
    cards: [
      {
        id: "faster",
        title: cardsCopy.fast,
        eta: fastEta,
        detail: fastTip,
        note: refusal,
        disabled: settled || !!refusal,
      },
      {
        id: "standard",
        title: cardsCopy.standard,
        eta: standardEta,
        detail: standardEta ? cardsCopy.onceConfirmed : undefined,
        spokenEta: standardSpoken,
        disabled: settled,
      },
    ],
    selected: settled ? "faster" : selected,
    settledNote: settled ? speedCopy.settledNote : undefined,
    blockedNote: refusal,
  }
}
