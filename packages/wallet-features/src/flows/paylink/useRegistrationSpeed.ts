import { useState } from "react"
import type { RegistrationSchedule } from "@obsidion/core/types"
import { goldenTicketCoverage } from "@obsidion/front-core/headless"
import {
  useSpeedChoice,
  useSpeedOutcome,
  type SpeedChoice,
  type SpeedOutcome,
} from "../withdraw/useSpeedChoice"
import type { WithdrawalSpeed } from "../../withdraw/withdrawalSpeed"
import { selectShownDecision, type SpeedDecision } from "../../paylink/registrationSpeed"
import copy from "../../paylink/registrationSpeed.copy"

export const REGISTRATION_OFFER_TIMEOUT_MS = 15_000

export interface RegistrationSpeed {
  choice: SpeedChoice
  outcome: SpeedOutcome
  proverTip?: bigint
  decision?: SpeedDecision
  settle: () => SpeedDecision | undefined
}

export function useRegistrationSpeed(
  session: Parameters<typeof useSpeedChoice>[0],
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
    withdrawalFee?: bigint
    initialSpeed?: WithdrawalSpeed
  },
): RegistrationSpeed {
  const choice = useSpeedChoice(session, {
    active,
    amount: noteAmount,
    initialSpeed,
    answerWithinMs: REGISTRATION_OFFER_TIMEOUT_MS,
  })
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
  const picked = {
    ...choice,
    setSpeed(speed: WithdrawalSpeed) {
      setPicks((n) => n + 1)
      choice.setSpeed(speed)
    },
  }
  return { choice: picked, outcome, proverTip: decision?.tip, decision, settle }
}
