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
  eta?: WithdrawalEta
  loading: boolean
  speed: WithdrawalSpeed
  setSpeed: (speed: WithdrawalSpeed) => void
  settled: boolean
  held: boolean
  pricedTip: bigint
}

export function useSpeedChoice(
  session: Parameters<typeof useFasterWithdrawal>[0],
  {
    active,
    amount,
    initialSpeed,
    answerWithinMs,
    held,
  }: {
    active: boolean
    amount?: bigint
    initialSpeed?: WithdrawalSpeed
    answerWithinMs?: number
    held?: FasterWithdrawal
  },
): SpeedChoice {
  const [chosen, setSpeed] = useState<WithdrawalSpeed | undefined>(initialSpeed)
  const live = useFasterWithdrawal(session, { active, answerWithinMs })
  const offer = held ?? live.offer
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
  blocked?: string
  proverTip: bigint
}

export function useSpeedOutcome(
  choice: SpeedChoice,
  covers: boolean | undefined,
  blockedCopy: string,
): SpeedOutcome {
  const { offer, settled, held, speed, setSpeed } = choice
  const blocked = selectFasterBlocked(offer, settled, held, covers) ? blockedCopy : undefined
  const [seenBlock, setSeenBlock] = useState<string>()
  if (seenBlock !== blocked) {
    setSeenBlock(blocked)
    if (blocked) setSpeed("standard")
  }
  const proverTip = selectSpeedTip(speed, offer, settled, !!blocked)
  return { blocked, proverTip }
}
