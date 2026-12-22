import { formatUnits, parseUnits, type Hex } from "viem"
import { decimalPlaces } from "../../../utils/validate"
import { WITHDRAWAL_TERMINAL_PHASES } from "./types"
import type { WithdrawalGroupLeg, WithdrawalPhase, WithdrawalRecord } from "./types"

export interface WithdrawalGroup {
  groupId: Hex
  legs: Partial<Record<WithdrawalGroupLeg, WithdrawalRecord>>
  records: WithdrawalRecord[]
}

const LEGS: readonly WithdrawalGroupLeg[] = ["gas", "funds"]

const PHASE_PRECEDENCE: readonly WithdrawalPhase[] = [
  "failed",
  "recoverable",
  "submitting",
  "l2_mined",
  "awaiting_proven",
  "finalizing_l1",
  "swapping",
  "bridging",
  "recovered",
  "done",
]

const legRank = (record: WithdrawalRecord): number =>
  record.groupLeg ? LEGS.indexOf(record.groupLeg) : LEGS.length

function legRecords(group: WithdrawalGroup): WithdrawalRecord[] {
  const legs = LEGS.flatMap((leg) => group.legs[leg] ?? [])
  return legs.length ? legs : group.records
}

export function withdrawalGroupsOf(records: readonly WithdrawalRecord[]): WithdrawalGroup[] {
  const byId = new Map<string, WithdrawalGroup>()
  const grouped = records
    .filter((r): r is WithdrawalRecord & { groupId: Hex } => r.groupId !== undefined)
    .sort((a, b) => a.startTime - b.startTime)
  for (const record of grouped) {
    const key = record.groupId.toLowerCase()
    let group = byId.get(key)
    if (!group) {
      group = { groupId: record.groupId, legs: {}, records: [] }
      byId.set(key, group)
    }
    group.records.push(record)
    if (record.groupLeg) group.legs[record.groupLeg] = record
  }
  for (const group of byId.values()) {
    group.records.sort((a, b) => legRank(a) - legRank(b) || a.startTime - b.startTime)
  }
  return [...byId.values()]
}

export function isWithdrawalGroupTerminal(group: WithdrawalGroup): boolean {
  return legRecords(group).every((r) => WITHDRAWAL_TERMINAL_PHASES.has(r.phase))
}

export const GAS_LEG_UNDERWAY: ReadonlySet<WithdrawalPhase> = new Set<WithdrawalPhase>([
  "l2_mined",
  "awaiting_proven",
  "finalizing_l1",
  "swapping",
  "done",
])

export function isFundsLegUnsent(group: WithdrawalGroup): boolean {
  const { gas, funds } = group.legs
  return !!gas && !funds && GAS_LEG_UNDERWAY.has(gas.phase)
}

export function worstWithdrawalPhase(group: WithdrawalGroup): WithdrawalPhase {
  const phases = new Set(legRecords(group).map((r) => r.phase))
  return PHASE_PRECEDENCE.find((phase) => phases.has(phase)) ?? "done"
}

export function withdrawalGroupTime(group: WithdrawalGroup): number {
  const legs = legRecords(group)
  const ends = legs.map((r) => r.endTime)
  return ends.every((t): t is number => t !== undefined)
    ? Math.max(...ends)
    : Math.max(...legs.map((r) => r.startTime))
}

export function withdrawalGroupAmount(group: WithdrawalGroup): string {
  const amounts = legRecords(group).map((r) => r.amount)
  const scale = Math.max(0, ...amounts.map(decimalPlaces))
  const sum = amounts.reduce((total, amount) => total + parseUnits(amount, scale), 0n)
  return formatUnits(sum, scale)
}
