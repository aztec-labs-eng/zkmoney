/**
 * The speed a ticket registration's burn takes. Registration needs no tip, so Faster, the default,
 * tips only when that buys a faster withdrawal and the note still covers the burn with it. Faster
 * is offered only where the rail that pays the burn takes its latency tip. The user's tap commits
 * the decision a surface shows, and the claim burns what was committed. A tap before the quote
 * answers commits Standard.
 */
import { useState } from "react"
import type { RegistrationSchedule } from "@obsidion/core/types"
import { goldenTicketCoverage, type Session } from "@obsidion/front-core/headless"
import {
  useSpeedChoice,
  useSpeedOutcome,
  type SpeedChoice,
  type SpeedOutcome,
} from "../withdraw/useSpeedChoice"
import type { WithdrawalSpeed } from "../../withdraw/withdrawalSpeed"
import { selectShownDecision, type SpeedDecision } from "../../paylink/registrationSpeed"
import copy from "../../paylink/registrationSpeed.copy"

/** A registration waits this long for its first quote, then goes ahead without a tip. */
export const REGISTRATION_OFFER_TIMEOUT_MS = 15_000

export interface RegistrationSpeed {
  choice: SpeedChoice
  outcome: SpeedOutcome
  /** The tip the split shows; unset while inactive, or until the quote, schedule and note read. */
  proverTip?: bigint
  /** What the split shows, as a tap commits it; undefined while `proverTip` is. */
  decision?: SpeedDecision
  /**
   * The decision for a tap that goes ahead before the quote answers: Standard with no tip, and the
   * choice moves to Standard so a later quote keeps it. Inactive, there is none.
   */
  settle: () => SpeedDecision | undefined
}

/** The speed choice a split surface shows while `active`, and the decision a tap commits. */
export function useRegistrationSpeed(
  session: Pick<Parameters<typeof useSpeedChoice>[0], "page" | "wallet"> &
    Pick<Session, "fundingOffer">,
  {
    active,
    noteAmount,
    schedule,
    withdrawalFee,
    initialSpeed,
  }: {
    active: boolean
    noteAmount?: bigint
    schedule?: RegistrationSchedule
    /** The source executor's withdrawal fee. */
    withdrawalFee?: bigint
    initialSpeed?: WithdrawalSpeed
  },
): RegistrationSpeed {
  const choice = useSpeedChoice(
    {
      fasterOffer: session.fundingOffer,
      page: session.page,
      wallet: session.wallet,
      sponsoredAllowance: null,
    },
    {
      active,
      // The link's voucher pays the burn, and the session's allowance nothing.
      charge: () => undefined,
      amount: noteAmount,
      initialSpeed,
      answerWithinMs: REGISTRATION_OFFER_TIMEOUT_MS,
    },
  )
  const offer = choice.offer
  const covers =
    offer && noteAmount !== undefined && schedule && withdrawalFee !== undefined
      ? goldenTicketCoverage(noteAmount, schedule, offer.proverTip, withdrawalFee).covers
      : undefined
  const outcome = useSpeedOutcome(choice, covers, copy.tipBlocked)
  const [picks, setPicks] = useState(0)
  const decision = selectShownDecision({
    active,
    schedule,
    loading: choice.loading,
    offer,
    noteAmount,
    proverTip: outcome.proverTip,
    speed: choice.speed,
    withdrawalFee,
    picks,
  })
  const settle = (): SpeedDecision | undefined => {
    if (decision || !active) return decision
    choice.setSpeed("standard")
    return { tip: 0n, speed: "standard", withdrawalFee, picks }
  }
  // The picker's changes count as the user's; the fallback to Standard does not.
  const picked = {
    ...choice,
    setSpeed(speed: WithdrawalSpeed) {
      setPicks((n) => n + 1)
      choice.setSpeed(speed)
    },
  }
  return { choice: picked, outcome, proverTip: decision?.tip, decision, settle }
}
