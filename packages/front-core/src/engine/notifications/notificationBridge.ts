import {
  hiddenBehindOwnWithdrawal,
  isDepositToPrevious,
  withdrawalIntent,
  type ActivityItem,
  type BridgeActivityItem,
} from "../feed/feedRules"
import type { WithdrawalPhase, WithdrawalRecord } from "../../core/services/bridge/types"
import type { MoveRecord } from "../moves/moveTransition"
import {
  isWithdrawalGroupTerminal,
  withdrawalGroupAmount,
  withdrawalGroupsOf,
  withdrawalGroupTime,
  worstWithdrawalPhase,
  type WithdrawalGroup,
} from "../../core/services/bridge/withdrawalGroups"
import { upgradeBatchArrived } from "../../core/migration/upgradeActivity"
import { chainUpgradeBatches } from "../../core/migration/chainUpgradeBatches"
import { sipaCredits, sipaPaymentIndex } from "../../core/services/deposits/sipaCredits"
import {
  upgradeRunValue,
  upgradeRunsOf,
  type UpgradePricing,
  type UpgradeRun,
} from "../../core/migration/upgradeRuns"
import {
  sipaReasonShown,
  type SipaProcessingKind,
  type SipaProcessingState,
} from "../../core/services/deposits/sipaProcessing"
import {
  depositSettlesIn,
  isAccountMoveSipa,
  isUnfundedSipaDeposit,
  type SIPADepositPhase,
  type SipaDeposit,
} from "../deposits/sipaDeposits"
import type { UpgradeBatchItem } from "../../core/migration/upgradeActivity"
import type { Loaded } from "../store/recordSource"
import type { RecordSet } from "../store/persistentStore"
import { NOTIFICATION_WINDOW_MS } from "./notifications"

export const LIVE_WITHDRAWAL_PHASES: ReadonlySet<WithdrawalPhase> = new Set<WithdrawalPhase>([
  "l2_mined",
  "awaiting_proven",
  "finalizing_l1",
  "swapping",
  "bridging",
])

export const LIVE_DEPOSIT_PHASES: ReadonlySet<SIPADepositPhase> = new Set<SIPADepositPhase>([
  "funding",
  "funded",
  "broadcast",
  "sweeping",
  "pendingClaim",
])

const UNRELEASED: ReadonlySet<WithdrawalPhase> = new Set<WithdrawalPhase>([
  "l2_mined",
  "awaiting_proven",
  "finalizing_l1",
])

export type BridgeTarget =
  | {
      type: "bridge.txDetail"
      bridgeKind: "deposit"
      sourceId: string
      landing?: { settlesIn?: string }
    }
  | { type: "bridge.txDetail"; bridgeKind: "withdrawal"; sourceId: string; l2TxHash?: string }

export type BurnMove = Pick<MoveRecord, "direction" | "intoHoldingId">

export type BridgeAbout =
  | {
      kind: "bridgeLive"
      item: BridgeActivityItem
      migration: boolean
      reason?: SipaProcessingKind
      move?: BurnMove
    }
  | {
      kind: "bridgeEnded"
      item: BridgeActivityItem
      outcome: "done" | "failed"
      migration: boolean
      move?: BurnMove
    }
  | { kind: "upgradeRun"; run: UpgradeRun; done: boolean; value?: bigint }

export interface BridgeEntry {
  id: string
  about: BridgeAbout
  timestampMs: number
  severity: "info" | "success" | "error"
  icon: string
  pending: boolean
  target: BridgeTarget | { type: "upgrade.run"; run: string }
  settledAt?: number
  seenWith?: string
}

export interface BridgeSources {
  deposits: RecordSet<SipaDeposit>
  withdrawals: Loaded<WithdrawalRecord>
  upgrades: {
    items: readonly UpgradeBatchItem[]
    recipients: ReadonlySet<string>
    loaded: boolean
  }
  processing: ReadonlyMap<string, SipaProcessingState>
  moves: readonly MoveRecord[]
  previousAccount?: string
  upgradePricing?: UpgradePricing
}

const DONE = { icon: "checkmark.circle.fill", severity: "success" } as const
const FAILED = { icon: "exclamationmark.triangle.fill", severity: "error" } as const

function activityItems(sources: BridgeSources, now: number): ActivityItem[] {
  const withdrawals = sources.withdrawals.records
  const { upgrades } = sources
  const chainBatches = upgrades.loaded
    ? chainUpgradeBatches(sources.deposits.records, upgrades.recipients)
    : []
  return [
    ...sources.deposits.records
      .filter((record) => !hiddenBehindOwnWithdrawal(record, withdrawals, now))
      .flatMap((stored) =>
        sipaCredits(stored).map(({ record, payment }): ActivityItem => {
          if (payment) return { kind: "bridge.sipaDeposit", record, payment }
          const processing = sources.processing.get(record.sipaAddress.toLowerCase())
          return processing
            ? { kind: "bridge.sipaDeposit", record, processing }
            : { kind: "bridge.sipaDeposit", record }
        }),
      ),
    ...withdrawals.map<ActivityItem>((record) => ({ kind: "bridge.withdrawal", record })),
    ...[...upgrades.items, ...chainBatches].map<ActivityItem>((batch) => ({
      kind: "upgrade.batch",
      batch,
    })),
  ]
}

function terminalPhase(item: BridgeActivityItem): "done" | "failed" | null {
  const { phase } = item.record
  if (item.kind === "bridge.withdrawal") {
    if (phase === "recovered") return "done"
    return phase === "done" || phase === "failed" ? phase : null
  }
  if (phase === "claimed" || phase === "recovered") return "done"
  return phase === "failed" ? "failed" : null
}

function rebuiltLive(record: WithdrawalRecord, now: number): boolean {
  if (record.phase === "l2_mined") return false
  if (record.startTimeEstimated || now - record.startTime > NOTIFICATION_WINDOW_MS) return false
  return record.phase !== "finalizing_l1" || record.unspentAt !== undefined
}

function liveOf(item: BridgeActivityItem, now: number): { reason?: SipaProcessingKind } | null {
  if (item.kind === "bridge.sipaDeposit") {
    if (sipaReasonShown(item.processing, item.record, now))
      return { reason: item.processing.reason.kind }
    const { phase } = item.record
    return !isUnfundedSipaDeposit(item.record) && LIVE_DEPOSIT_PHASES.has(phase) ? {} : null
  }
  const { record } = item
  if (record.rebuilt && UNRELEASED.has(record.phase) && !rebuiltLive(record, now)) return null
  return LIVE_WITHDRAWAL_PHASES.has(record.phase) ? {} : null
}

function groupAsItem(group: WithdrawalGroup): BridgeActivityItem {
  const legs = [group.legs.gas, group.legs.funds].filter((r): r is WithdrawalRecord => !!r)
  const over = (records: WithdrawalRecord[]): WithdrawalGroup => ({ ...group, legs: {}, records })
  const terminal = isWithdrawalGroupTerminal(group)
  const failed = terminal ? legs.find((r) => r.phase === "failed") : undefined
  const lead = failed ?? group.legs.funds ?? group.legs.gas ?? group.records[0]
  const live = legs.filter((r) => LIVE_WITHDRAWAL_PHASES.has(r.phase))
  const shown = terminal ? group : over(live)
  const phase = terminal || live.length ? worstWithdrawalPhase(shown) : "submitting"
  const amount = withdrawalGroupAmount(
    phase === "recovered" ? over(legs.filter((r) => r.phase === "recovered")) : group,
  )
  const startTime = Math.min(...group.records.map((r) => r.startTime))
  const endTime = terminal ? withdrawalGroupTime(group) : undefined
  return { kind: "bridge.withdrawal", record: { ...lead, phase, amount, startTime, endTime } }
}

const withdrawalKey = (record: WithdrawalRecord) =>
  record.groupId
    ? `withdrawal-group:${record.groupId.toLowerCase()}`
    : `withdrawal:${record.localId.toLowerCase()}`

export function bridgeLiveId(item: BridgeActivityItem): string {
  return item.kind === "bridge.withdrawal"
    ? `bridge:${withdrawalKey(item.record)}:inflight`
    : `bridge:sipaDeposit:${item.record.sipaAddress.toLowerCase()}:inflight`
}

function endedId(item: BridgeActivityItem, outcome: "done" | "failed"): string {
  if (item.kind === "bridge.withdrawal") {
    const { record } = item
    const leg = record.groupId && outcome === "failed" ? `:${record.localId.toLowerCase()}` : ""
    return `bridge:${withdrawalKey(record)}:${outcome}${leg}`
  }
  const { record } = item
  return `bridge:sipaDeposit:${record.sipaAddress.toLowerCase()}:${
    sipaPaymentIndex(record) ?? ""
  }:${outcome}`
}

function targetOf(item: BridgeActivityItem, lands = false): BridgeTarget {
  return item.kind === "bridge.withdrawal"
    ? {
        type: "bridge.txDetail",
        bridgeKind: "withdrawal",
        sourceId: item.record.localId,
        l2TxHash: item.record.l2TxHash,
      }
    : {
        type: "bridge.txDetail",
        bridgeKind: "deposit",
        sourceId: `${item.record.sipaAddress.toLowerCase()}${
          item.payment ? `:${item.payment}` : ""
        }`,
        ...(lands ? { landing: { settlesIn: depositSettlesIn(item.record) } } : {}),
      }
}

function migrationMatcher(items: BridgeActivityItem[], upgradeArrivals: ReadonlySet<string>) {
  const arrivals = new Set([
    ...items.flatMap((i) =>
      i.kind === "bridge.withdrawal" && i.record.intent === "migration"
        ? [i.record.recipient.toLowerCase()]
        : [],
    ),
    ...upgradeArrivals,
  ])
  return (item: BridgeActivityItem) =>
    item.kind === "bridge.withdrawal"
      ? item.record.intent === "migration"
      : isAccountMoveSipa(item.record) || arrivals.has(item.record.sipaAddress.toLowerCase())
}

const awaitsValue = (run: UpgradeRun, value: bigint | undefined, pricing?: UpgradePricing) =>
  run.complete && value === undefined && pricing?.settled === false

export function bridgeEntries(sources: BridgeSources, now: number): BridgeEntry[] {
  const items = activityItems(sources, now)
  const all = items.filter(
    (i): i is BridgeActivityItem =>
      i.kind === "bridge.sipaDeposit" || i.kind === "bridge.withdrawal",
  )
  const withdrawals = all.flatMap((i) => (i.kind === "bridge.withdrawal" ? [i.record] : []))
  const paid = (record: WithdrawalRecord) =>
    sources.deposits.records.find(
      (d) => d.sipaAddress.toLowerCase() === record.recipient.toLowerCase(),
    )
  const bridge = all
    .filter(
      (i) =>
        i.record.intent !== "registration" &&
        !(i.kind === "bridge.withdrawal" && i.record.groupId) &&
        !(
          i.kind === "bridge.withdrawal" && withdrawalIntent(i.record, paid(i.record)) === "backup"
        ) &&
        !(i.kind === "bridge.sipaDeposit" && i.record.intent === "add-passkey") &&
        !(
          i.kind === "bridge.sipaDeposit" && isDepositToPrevious(i.record, sources.previousAccount)
        ),
    )
    .concat(withdrawalGroupsOf(withdrawals).map(groupAsItem))
  const runs = upgradeRunsOf(items)
  const runArrivals = new Set(
    runs.flatMap((run) => run.legs.map((leg) => leg.batch.recipient.toLowerCase())),
  )
  const ofRun = (item: BridgeActivityItem) =>
    item.kind === "bridge.sipaDeposit" && runArrivals.has(item.record.sipaAddress.toLowerCase())
  const isMigration = migrationMatcher(bridge, runArrivals)
  const moveOf = (item: BridgeActivityItem): { move?: BurnMove } => {
    if (item.kind !== "bridge.withdrawal" || !item.record.vaultMove) return {}
    const move = sources.moves.find((m) => m.withdrawalLocalId === item.record.localId)
    if (!move) return {}
    const { direction, intoHoldingId } = move
    return { move: { direction, ...(intoHoldingId === undefined ? {} : { intoHoldingId }) } }
  }
  const out: BridgeEntry[] = []

  for (const item of bridge) {
    if (ofRun(item)) continue
    const live = liveOf(item, now)
    if (!live) continue
    const migration = isMigration(item)
    out.push({
      id: bridgeLiveId(item),
      about: { kind: "bridgeLive", item, migration, ...live, ...moveOf(item) },
      timestampMs: item.record.startTime,
      severity: "info",
      icon: item.kind === "bridge.withdrawal" ? "arrow.up.right" : "arrow.down.left",
      pending: true,
      target: targetOf(item),
    })
  }
  const upgrading =
    runs.some((run) => !run.settled) ||
    items.some((i) => i.kind === "upgrade.batch" && i.batch.state === "planned" && i.batch.approved)
  for (const run of runs) {
    const live = `migration-run:${encodeURIComponent(run.run)}`
    const target = { type: "upgrade.run", run: run.run } as const
    const pricing = sources.upgradePricing
    const value = pricing && upgradeRunValue(run, pricing)
    if (!run.settled)
      out.push({
        id: live,
        about: { kind: "upgradeRun", run, done: false, value },
        timestampMs: Math.min(...run.legs.map((leg) => leg.batch.startTime)),
        severity: "info",
        icon: "arrow.down.left",
        pending: true,
        target,
      })
    if (!run.complete || upgrading || awaitsValue(run, value, pricing)) continue
    const count = run.inferred ? "" : `:${run.legs.length}`
    const at = Math.max(...run.legs.map((leg) => leg.arrival?.endTime ?? 0))
    out.push({
      id: `${live}:done${count}`,
      about: { kind: "upgradeRun", run, done: true, value },
      timestampMs: at,
      ...DONE,
      pending: false,
      target,
      settledAt: at,
      ...(run.inferred ? {} : { seenWith: live }),
    })
  }
  for (const item of bridge) {
    const outcome = terminalPhase(item)
    const endTime = item.record.endTime
    if (!outcome || endTime == null) continue
    if (outcome === "done" && ofRun(item) && upgradeBatchArrived(item.record as SipaDeposit))
      continue
    const migration = isMigration(item)
    if (migration && item.kind === "bridge.withdrawal" && outcome === "done") continue
    const dropped = item.kind === "bridge.withdrawal" && item.record.droppedBurn
    out.push({
      id: endedId(item, outcome),
      about: { kind: "bridgeEnded", item, outcome, migration, ...moveOf(item) },
      timestampMs: endTime,
      ...(outcome === "done" ? DONE : FAILED),
      pending: false,
      target: targetOf(item, outcome === "done" && !migration && item.record.phase !== "recovered"),
      ...(dropped ? {} : { settledAt: endTime }),
    })
  }
  return out
}

export function recoveredWithdrawalIds(withdrawals: Loaded<WithdrawalRecord>): string[] {
  if (!withdrawals.hydrated) return []
  const replaced = new Set(
    withdrawalGroupsOf(withdrawals.records).flatMap((group) =>
      group.records
        .filter((r) => r.groupLeg && group.legs[r.groupLeg]?.localId !== r.localId)
        .map((r) => r.localId),
    ),
  )
  return withdrawals.records.flatMap((record) => {
    if (record.groupId && !record.groupLeg) return []
    if (record.phase === "failed" && !replaced.has(record.localId)) return []
    return [endedId({ kind: "bridge.withdrawal", record }, "failed")]
  })
}
