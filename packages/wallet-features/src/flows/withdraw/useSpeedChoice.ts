/**
 * The Standard/Faster choice every tipped burn offers. A flow reads the choice, prices its fee with
 * `pricedTip`, then settles the tip it burns against what it can afford.
 */
import { useState } from "react"
import {
  fasterIsWorthIt,
  type FasterWithdrawal,
  type WithdrawalEta,
} from "@obsidion/front-core/headless"
import { useFasterWithdrawal } from "./useFasterWithdrawal"
import { opensOnFaster, selectFasterBlocked, selectSpeedTip } from "../../withdraw/speedChoice"
import type { WithdrawalSpeed } from "../../withdraw/withdrawalSpeed"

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

export function useSpeedChoice(
  session: Parameters<typeof useFasterWithdrawal>[0],
  {
    active,
    charge,
    amount,
    initialSpeed,
    answerWithinMs,
    held,
  }: {
    active: boolean
    /** What the flow charges the session's allowance on Faster, which is offered only while covered. */
    charge: Parameters<typeof useFasterWithdrawal>[1]["charge"]
    /** What the burn moves, in the tip's token; the opening choice weighs the tip against it. */
    amount?: bigint
    /** Overrides the opening choice, which is otherwise decided once by {@link opensOnFaster}. */
    initialSpeed?: WithdrawalSpeed
    answerWithinMs?: number
    held?: FasterWithdrawal
  },
): SpeedChoice {
  const [chosen, setSpeed] = useState<WithdrawalSpeed | undefined>(initialSpeed)
  const live = useFasterWithdrawal(session, { active, charge, answerWithinMs })
  const offer = held ?? live.offer
  // Fixed by the first settled offer, so re-quotes around the limit never flip it; reopened with
  // the flow.
  const [opening, setOpening] = useState<WithdrawalSpeed>()
  const settledOffer = held ?? (live.current ? live.offer : undefined)
  if (!active && opening !== undefined) setOpening(undefined)
  if (active && opening === undefined && settledOffer && amount !== undefined) {
    setOpening(opensOnFaster(settledOffer, amount) ? "faster" : "standard")
  }
  const speed = chosen ?? opening ?? "standard"
  const settled = !held && !!offer && !fasterIsWorthIt(offer)
  const pricedTip = selectSpeedTip(speed, offer, settled)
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
 * while that is unknown, which blocks nothing. `blockedCopy` is the view's words for a refused
 * Faster.
 */
export function useSpeedOutcome(
  choice: SpeedChoice,
  covers: boolean | undefined,
  blockedCopy: string,
): SpeedOutcome {
  const { offer, settled, held, speed, setSpeed } = choice
  const blocked = selectFasterBlocked(offer, settled, held, covers) ? blockedCopy : undefined
  // Each block falls back to Standard, and that counts as the choice.
  const [seenBlock, setSeenBlock] = useState<string>()
  if (seenBlock !== blocked) {
    setSeenBlock(blocked)
    if (blocked) setSpeed("standard")
  }
  const proverTip = selectSpeedTip(speed, offer, settled, !!blocked)
  return { blocked, proverTip }
}
