import type { SIPADepositPhase } from "@obsidion/core/types"
import type { ActivityItem } from "../../engine/feed/feedRules"
import {
  isSettledSipaPhase,
  shownSipaPhase,
  type SipaDeposit,
} from "../../engine/deposits/sipaDeposits"
import { savingsValue } from "../services/savings/savingsMath"
import {
  upgradeBatchArrived,
  upgradeBatchFigure,
  upgradeRunTotal,
  type UpgradeBatchItem,
} from "./upgradeActivity"

/** One batch of an upgrade, with the deposit that brings it once one is seen. */
export interface UpgradeLeg {
  batch: UpgradeBatchItem
  arrival?: SipaDeposit
}

/** One upgrade run over its batches, as Activity's row and the bell's entry show it. */
export interface UpgradeRun {
  run: string
  legs: UpgradeLeg[]
  /** Legs whose deposit is credited. */
  arrived: number
  /** Every leg's deposit is credited. */
  complete: boolean
  /** Nothing more arrives: every leg's deposit has settled, credited or not. */
  settled: boolean
  /** What reaches the balance (`upgradeRunTotal`). */
  total: bigint
  time: number
  /** Read off chain: discovery may still add legs to it. */
  inferred: boolean
}

/** The batches in the order they were planned (`remaining-N`). */
const legOrder = (leg: UpgradeLeg) => Number(/(\d+)$/.exec(leg.batch.id)?.[1] ?? 0)

export const legArrived = (leg: UpgradeLeg) => upgradeBatchArrived(leg.arrival)

/** Nothing more arrives for a leg: its deposit settled, credited or not. */
export const legSettled = (leg: Pick<UpgradeLeg, "arrival">) =>
  !!leg.arrival && isSettledSipaPhase(leg.arrival.phase)

/** The feed's upgrade batches by run, each with its deposit; a run shows once a batch is sent. */
export function upgradeRunsOf(items: readonly ActivityItem[]): UpgradeRun[] {
  const deposits = new Map(
    items.flatMap((item) =>
      item.kind === "bridge.sipaDeposit" && !item.payment
        ? [[item.record.sipaAddress.toLowerCase(), item.record] as const]
        : [],
    ),
  )
  const runs = new Map<string, UpgradeLeg[]>()
  for (const item of items) {
    if (item.kind !== "upgrade.batch") continue
    const legs = runs.get(item.batch.run) ?? []
    legs.push({ batch: item.batch, arrival: deposits.get(item.batch.recipient.toLowerCase()) })
    runs.set(item.batch.run, legs)
  }
  return [...runs.entries()]
    .filter(([, legs]) => legs.some((leg) => leg.batch.state !== "planned"))
    .map(([run, legs]) => {
      legs.sort((a, b) => legOrder(a) - legOrder(b))
      const arrived = legs.filter(legArrived).length
      return {
        run,
        legs,
        arrived,
        complete: arrived === legs.length,
        settled: legs.every(legSettled),
        total: upgradeRunTotal(legs),
        inferred: legs.every((leg) => leg.batch.inferred),
        time: Math.max(
          ...legs.map((leg) => Math.max(leg.batch.startTime, leg.arrival?.endTime ?? 0)),
        ),
      }
    })
}

/** Every SIPA an upgrade batch pays: its deposit is one of the run's legs, not a row of its own. */
export function upgradeRecipients(items: readonly ActivityItem[]): ReadonlySet<string> {
  return new Set(
    items.flatMap((item) =>
      item.kind === "upgrade.batch" ? [item.batch.recipient.toLowerCase()] : [],
    ),
  )
}

/** The deposit that speaks for a leg: seen, and funded or swept. */
export function legDeposit(leg: UpgradeLeg): SipaDeposit | undefined {
  const arrival = leg.arrival
  return arrival && (arrival.sweepTxHash || BigInt(arrival.amountAtomic) > 0n) ? arrival : undefined
}

/** Where a leg stands: its batch's step until its deposit speaks for it, then the deposit's phase. */
export type UpgradeStep = "awaitingApproval" | "approved" | "releasing" | SIPADepositPhase

/** Where a batch stands until its deposit speaks for it. */
export function upgradeBatchStep(batch: Pick<UpgradeBatchItem, "state" | "approved">): UpgradeStep {
  switch (batch.state) {
    case "planned":
      return batch.approved ? "approved" : "awaitingApproval"
    case "sent":
    case "refunded":
      return "releasing"
    // On the destination but not yet credited: its deposit still has to be claimed.
    case "received":
      return "funded"
  }
}

/** Where a leg stands: its deposit's phase once that speaks for it, its batch's step until then. */
export function upgradeLegStep(leg: UpgradeLeg): UpgradeStep {
  const deposit = legDeposit(leg)
  return deposit ? shownSipaPhase(deposit) : upgradeBatchStep(leg.batch)
}

/** A leg's steps before it settles, earliest first. */
const STEPS: readonly UpgradeStep[] = [
  "awaitingApproval",
  "approved",
  "releasing",
  "funding",
  "funded",
  "broadcast",
  "sweeping",
  "pendingClaim",
]

/**
 * A run's row step: the least advanced step among legs still to settle, a stop such as a deposit
 * that needs recovery first. None once nothing more arrives.
 */
export function upgradeRunStep(run: UpgradeRun): UpgradeStep | undefined {
  if (run.settled) return undefined
  const rank = (step: UpgradeStep) => STEPS.indexOf(step)
  return run.legs
    .filter((leg) => !legSettled(leg))
    .map(upgradeLegStep)
    .sort((a, b) => rank(a) - rank(b))[0]
}

export interface UpgradePricing {
  mainToken?: string
  savingsToken?: string
  sharePrice?: bigint
  /** The token run `run` credits, which values a batch until its deposit is swept. */
  runToken?(run: string): string | undefined
  /** Every input has given its first answer, so a run still unpriced is not about to be priced. */
  settled: boolean
}

/** Dollar value in the credited asset. An unknown credited token or Savings price stays unknown. */
export function upgradeLegValue(leg: UpgradeLeg, pricing: UpgradePricing): bigint | undefined {
  if (legSettled(leg) && !legArrived(leg)) return 0n
  const arrival = leg.arrival
  const token = (
    arrival?.netAmount == null
      ? pricing.runToken?.(leg.batch.run)
      : arrival.rowToken ?? arrival.tokenAddress
  )?.toLowerCase()
  if (!token) return undefined
  const amount = upgradeBatchFigure(leg.batch, arrival)
  if (token === pricing.mainToken?.toLowerCase()) return amount
  if (token === pricing.savingsToken?.toLowerCase() && pricing.sharePrice !== undefined)
    return savingsValue(amount, pricing.sharePrice)
  return undefined
}

export function upgradeRunValue(run: UpgradeRun, pricing: UpgradePricing): bigint | undefined {
  let total = 0n
  for (const leg of run.legs) {
    const value = upgradeLegValue(leg, pricing)
    if (value === undefined) return undefined
    total += value
  }
  return total
}
