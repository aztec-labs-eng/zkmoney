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

export interface UpgradeLeg {
  batch: UpgradeBatchItem
  arrival?: SipaDeposit
}

export interface UpgradeRun {
  run: string
  legs: UpgradeLeg[]
  arrived: number
  complete: boolean
  settled: boolean
  total: bigint
  time: number
  inferred: boolean
}

const legOrder = (leg: UpgradeLeg) => Number(/(\d+)$/.exec(leg.batch.id)?.[1] ?? 0)

export const legArrived = (leg: UpgradeLeg) => upgradeBatchArrived(leg.arrival)

export const legSettled = (leg: Pick<UpgradeLeg, "arrival">) =>
  !!leg.arrival && isSettledSipaPhase(leg.arrival.phase)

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

export function upgradeRecipients(items: readonly ActivityItem[]): ReadonlySet<string> {
  return new Set(
    items.flatMap((item) =>
      item.kind === "upgrade.batch" ? [item.batch.recipient.toLowerCase()] : [],
    ),
  )
}

export function legDeposit(leg: UpgradeLeg): SipaDeposit | undefined {
  const arrival = leg.arrival
  return arrival && (arrival.sweepTxHash || BigInt(arrival.amountAtomic) > 0n) ? arrival : undefined
}

export type UpgradeStep = "awaitingApproval" | "approved" | "releasing" | SIPADepositPhase

export function upgradeBatchStep(batch: Pick<UpgradeBatchItem, "state" | "approved">): UpgradeStep {
  switch (batch.state) {
    case "planned":
      return batch.approved ? "approved" : "awaitingApproval"
    case "sent":
    case "refunded":
      return "releasing"
    case "received":
      return "funded"
  }
}

export function upgradeLegStep(leg: UpgradeLeg): UpgradeStep {
  const deposit = legDeposit(leg)
  return deposit ? shownSipaPhase(deposit) : upgradeBatchStep(leg.batch)
}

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
  runToken?(run: string): string | undefined
  settled: boolean
}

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
