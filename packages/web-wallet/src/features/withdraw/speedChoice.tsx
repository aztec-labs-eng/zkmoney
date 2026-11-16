/**
 * The Standard/Faster choice every tipped burn offers, and the row that shows it. A flow reads the
 * choice, prices its fee with `pricedTip`, then settles the tip it burns against what it can afford.
 */
import { useState } from "react"
import {
  openingSpeed,
  speedTerms,
  type FasterWithdrawal,
  type WithdrawalEta,
  type WithdrawalSpeed,
} from "@obsidion/front-core"
import { useFasterWithdrawal } from "./useFasterWithdrawal"
import { WithdrawalSpeedChecking, WithdrawalSpeedPicker } from "./WithdrawalSpeedPicker"
import { formatPublicLimit } from "../limits/publicLimit"

export const FASTER_BLOCKED_COPY = "The amount can't cover the tip"
/** Why Faster is refused where the tip rides on top of the amount. */
export const BALANCE_TIP_BLOCKED_COPY = "Your balance can't cover the tip"
export const LIMIT_TIP_BLOCKED_COPY = `The tip would put this over the ${formatPublicLimit()} limit`

export interface SpeedChoice {
  offer?: FasterWithdrawal
  /** The standard ETA of the latest quote, tip or not. */
  eta?: WithdrawalEta
  /** The first quote is still out. */
  loading: boolean
  speed: WithdrawalSpeed
  setSpeed: (speed: WithdrawalSpeed) => void
  /** No tip would help: Faster shows as chosen and the burn carries none. */
  settled: boolean
  /** An offer a planned burn is bound to: it stands whatever later quotes say. */
  held: boolean
  /** The tip to price the fee with: the chosen one, before affordability is known. */
  pricedTip: bigint
}

export function useSpeedChoice({
  active,
  amount,
  initialSpeed,
  answerWithinMs,
  held,
}: {
  active: boolean
  /** What the burn moves, in the tip's token; the opening choice weighs the tip against it. */
  amount?: bigint
  /** Overrides the opening choice, which is otherwise decided once by {@link openingSpeed}. */
  initialSpeed?: WithdrawalSpeed
  answerWithinMs?: number
  held?: FasterWithdrawal
}): SpeedChoice {
  const [chosen, setSpeed] = useState<WithdrawalSpeed | undefined>(initialSpeed)
  const live = useFasterWithdrawal({ active, answerWithinMs })
  const offer = held ?? live.offer
  const [opening, setOpening] = useState<WithdrawalSpeed>()
  const settledOffer = held ?? (live.current ? live.offer : undefined)
  const next = openingSpeed(opening, { active, offer: settledOffer, amount })
  if (next !== opening) setOpening(next)
  const speed = chosen ?? opening ?? "standard"
  const { settled, pricedTip } = speedTerms({ speed, offer, held: !!held })
  return {
    offer,
    eta: live.eta,
    loading: live.loading,
    speed,
    setSpeed,
    settled,
    held: !!held,
    pricedTip,
  }
}

export interface SpeedOutcome {
  /** Why Faster cannot be chosen; the choice falls back to Standard. */
  blocked?: string
  /** What the burn carries. */
  proverTip: bigint
}

/**
 * The tip a choice burns once `covers` says whether the flow can afford the offer's tip; undefined
 * while that is unknown, which blocks nothing.
 */
export function useSpeedOutcome(
  choice: SpeedChoice,
  covers: boolean | undefined,
  blockedCopy = FASTER_BLOCKED_COPY,
): SpeedOutcome {
  const { offer, held, speed, setSpeed } = choice
  const terms = speedTerms({ speed, offer, held, covers })
  const blocked = terms.blocked ? blockedCopy : undefined
  // Each block falls back to Standard, and that counts as the choice.
  const [seenBlock, setSeenBlock] = useState<string>()
  if (seenBlock !== blocked) {
    setSeenBlock(blocked)
    if (blocked) setSpeed("standard")
  }
  return { blocked, proverTip: terms.proverTip }
}

/** The Speed row: checking while the first quote is out, then the choice; nothing without an offer. */
export function SpeedRow({
  choice,
  outcome,
  disabled,
  afterSeconds,
}: {
  choice: SpeedChoice
  outcome: SpeedOutcome
  disabled?: boolean
  /** Seconds the trip takes after the release, such as a bridge's leg. */
  afterSeconds?: number
}) {
  if (!choice.offer) return choice.loading ? <WithdrawalSpeedChecking /> : null
  return (
    <WithdrawalSpeedPicker
      value={choice.speed}
      onChange={choice.setSpeed}
      faster={choice.offer}
      settled={choice.settled}
      fasterBlocked={outcome.blocked}
      disabled={disabled}
      afterSeconds={afterSeconds}
    />
  )
}
