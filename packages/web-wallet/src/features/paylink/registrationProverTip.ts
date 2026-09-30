/**
 * The prover tip a ticket registration's burn carries. Registration does not need one, so the burn
 * tips only when that buys a faster withdrawal and the note still covers the burn with it. A surface
 * showing the split commits its decision, and the claim burns what was committed.
 */
import { useEffect, useRef, useState } from "react"
import type { RegistrationSchedule } from "@obsidion/core/types"
import {
  goldenTicketCoverage,
  type GoldenTicketCuts,
  type WithdrawalSpeedupNode,
} from "@obsidion/front-core"
import { withTimeout } from "../../lib/withTimeout"
import {
  fasterIsWorthIt,
  fasterWithdrawalOffer,
  loadFasterWithdrawal,
  type FasterWithdrawal,
  type LoadFasterWithdrawal,
} from "../withdraw/useFasterWithdrawal"

const OFFER_TIMEOUT_MS = 15_000

/** The tip to commit: the offer's when it is worth it and the note covers the burn with it, else 0. */
export function registrationProverTip(
  offer: FasterWithdrawal | undefined,
  noteAmount: bigint | undefined,
  schedule: RegistrationSchedule,
  cuts: GoldenTicketCuts,
): bigint {
  if (!offer || !fasterIsWorthIt(offer) || noteAmount === undefined) return 0n
  return goldenTicketCoverage(noteAmount, schedule, cuts, offer.proverTip).covers
    ? offer.proverTip
    : 0n
}

/** The faster offer; none when the load fails or stalls. */
export async function loadRegistrationOffer(
  node: WithdrawalSpeedupNode,
  load: LoadFasterWithdrawal = loadFasterWithdrawal,
): Promise<FasterWithdrawal | undefined> {
  try {
    return fasterWithdrawalOffer(await withTimeout(load(node), OFFER_TIMEOUT_MS))
  } catch {
    return undefined
  }
}

/**
 * The tip a split surface commits, from one quote each time it turns `active`; undefined while that
 * quote is out or the schedule or cuts are unread. Inactive, it holds the last tip it committed.
 * A new `commitKey` (the target `onCommit` writes to) commits the same tip again.
 */
export function useRegistrationProverTip({
  active,
  node,
  noteAmount,
  schedule,
  cuts,
  onCommit,
  commitKey,
  load = loadFasterWithdrawal,
}: {
  active: boolean
  node?: WithdrawalSpeedupNode
  noteAmount?: bigint
  schedule?: RegistrationSchedule
  cuts?: GoldenTicketCuts
  onCommit: (tip: bigint) => void
  commitKey?: string
  load?: LoadFasterWithdrawal
}): bigint | undefined {
  const [offer, setOffer] = useState<{ value: FasterWithdrawal | undefined }>()
  const committed = useRef<bigint>(undefined)
  useEffect(() => {
    if (!active || !node) return
    let live = true
    void loadRegistrationOffer(node, load).then((value) => {
      if (live) setOffer({ value })
    })
    return () => {
      live = false
      setOffer(undefined)
    }
  }, [active, node, load])
  const tip =
    offer && schedule && cuts
      ? registrationProverTip(offer.value, noteAmount, schedule, cuts)
      : undefined
  useEffect(() => {
    if (!active || tip === undefined) return
    committed.current = tip
    onCommit(tip)
    // eslint-disable-next-line react-hooks/exhaustive-deps -- commits each decision once per target
  }, [active, tip, commitKey])
  return active ? tip : committed.current
}
