import {
  isBridgeActivityItem,
  isWithdrawalGroupTerminal,
  withdrawalAmounts,
  withdrawalGroupAmount,
  withdrawalGroupTime,
  withdrawalGroupsOf,
  worstWithdrawalPhase,
  WITHDRAWAL_TERMINAL_PHASES,
  type ActivityItem,
  type BridgeActivityItem,
  type WithdrawalGroup,
  type WithdrawalPhase,
  type WithdrawalRecord,
} from "../bridge"
import { depositAmounts } from "../deposits/depositAmounts"
import { WITHDRAWAL_PHASE_COPY } from "../bridge/withdrawalCopy"
import type { SIPADepositPhase } from "@obsidion/core/types"
import { isUnfundedSipaDeposit, type SIPADepositRecord } from "../deposits/SIPADepositStore"
import { AppNotificationStore } from "./AppNotificationStore"
import type {
  AppNotificationSeverity,
  BridgeNotificationTarget,
  CreateAppNotificationInput,
} from "./AppNotificationStore"
import { SnapshotNotificationProducer } from "./NotificationProducer"
import type { NotificationFeed, NotificationProducer } from "./NotificationProducer"
import { dollars } from "./TransferReceiveNotificationProducer"
import { logger } from "src/utils/logger"
import { AMOUNT_MAX_DECIMALS } from "src/utils/validate"
import { formatUnits, parseUnits } from "viem"

export type BridgeNotificationFeed = NotificationFeed<ActivityItem>

type TerminalBridgePhase = "done" | "failed"

/** Collapse a SIPA terminal phase onto the shared done/failed vocabulary. */
function sipaTerminalPhase(phase: SIPADepositRecord["phase"]): TerminalBridgePhase | null {
  if (phase === "claimed" || phase === "recovered") return "done"
  if (phase === "failed") return "failed"
  return null
}

/**
 * A withdrawal is terminal only at `done` (L1 payout observed), `recovered` (a swap's DAI
 * returned by the user) or `failed` (pre-mine local error). A post-mine `delayed` presentation is
 * DERIVED from a non-terminal phase, so it returns null here — no notification fires for it (a
 * false "Withdrawal failed" push on safe on-chain funds is a worse trust hit than a quiet in-app
 * delay). `recoverable` is parked on the user like a SIPA's, and stays quiet the same way.
 */
function withdrawalTerminalPhase(phase: WithdrawalRecord["phase"]): TerminalBridgePhase | null {
  if (phase === "recovered") return "done"
  return phase === "done" || phase === "failed" ? phase : null
}

/** The record's terminal phase in done/failed terms, or null when not terminal. */
function terminalPhaseForItem(item: BridgeActivityItem): TerminalBridgePhase | null {
  if (item.kind === "bridge.withdrawal") return withdrawalTerminalPhase(item.record.phase)
  return sipaTerminalPhase(item.record.phase)
}

/**
 * What the user is waiting on, per non-terminal phase. A phase absent from these maps has nothing in
 * flight — the deposit has not been funded yet (`resolved`), or it is parked waiting on the user
 * (`recoverable`), and a spinner would claim progress that is not happening. Kept short: the row
 * ellipsizes past roughly thirty characters including the amount.
 */
const SIPA_INFLIGHT: Partial<Record<SIPADepositPhase, string>> = {
  funding: "Awaiting transfer",
  funded: "Transfer received",
  broadcast: "Deposit detected",
  sweeping: "Moving into the pool",
  pendingClaim: "Crediting balance",
}

/** What a deposit's live row says it is waiting on; undefined for one not yet funded, parked, or settled. */
export function sipaDepositInflightLabel(record: SIPADepositRecord): string | undefined {
  return isUnfundedSipaDeposit(record) ? undefined : SIPA_INFLIGHT[record.phase]
}

/**
 * A withdrawal's burn before it mines is the front's own operation, which the front shows with
 * whether the tab may close; the live row starts once the chain has it.
 */
function inflightLabel(item: BridgeActivityItem, migration: boolean): string | undefined {
  if (migration) {
    if (item.kind === "bridge.withdrawal") {
      const phase = item.record.phase
      return phase === "submitting" || !WITHDRAWAL_PHASE_COPY[phase].live
        ? undefined
        : "Leaving old network"
    }
    // Funded and on its way in; before that the exit's row says where the funds are.
    return !isUnfundedSipaDeposit(item.record) && SIPA_INFLIGHT[item.record.phase]
      ? "Arriving on new network"
      : undefined
  }
  if (item.kind === "bridge.withdrawal") {
    return item.record.phase === "submitting"
      ? undefined
      : WITHDRAWAL_PHASE_COPY[item.record.phase].live
  }
  return isUnfundedSipaDeposit(item.record) ? undefined : SIPA_INFLIGHT[item.record.phase]
}

/** Live copy in machine order; the least advanced in-flight leg names its group's row. */
const LIVE_PHASE_ORDER: readonly WithdrawalPhase[] = [
  "submitting",
  "l2_mined",
  "awaiting_proven",
  "finalizing_l1",
  "swapping",
]

/**
 * A group's live row names its least advanced in-flight leg. No row while every in-flight leg is
 * still the front's own operation (`submitting`): the sheet is open on the first burn, or on a
 * funds leg sent again on its own.
 */
function groupInflightLabel(group: WithdrawalGroup): string | undefined {
  // A leg still submitting is the front's own operation row; the group row reports the rest.
  const inflight = groupLegs(group).filter(
    (r) => !WITHDRAWAL_TERMINAL_PHASES.has(r.phase) && r.phase !== "submitting",
  )
  if (!inflight.length) return undefined
  const phases = new Set(inflight.map((r) => r.phase))
  const phase = LIVE_PHASE_ORDER.find((p) => phases.has(p))
  return phase && WITHDRAWAL_PHASE_COPY[phase].live
}

function groupLegs(group: WithdrawalGroup): WithdrawalRecord[] {
  return [group.legs.gas, group.legs.funds].filter((r): r is WithdrawalRecord => r !== undefined)
}

function legsOf(records: WithdrawalRecord[]): WithdrawalGroup["legs"] {
  return {
    gas: records.find((r) => r.groupLeg === "gas"),
    funds: records.find((r) => r.groupLeg === "funds"),
  }
}

/** The record a group's row opens: the funds leg is the withdrawal proper, the gas leg its escort. */
function groupPrimary(group: WithdrawalGroup): WithdrawalRecord {
  return group.legs.funds ?? group.legs.gas ?? group.records[0]
}

/** A leg of a fresh-address withdrawal reports through its group, never on its own. */
function isGroupedLeg(item: BridgeActivityItem): boolean {
  return item.kind === "bridge.withdrawal" && item.record.groupId !== undefined
}

function withdrawalRecords(items: BridgeActivityItem[]): WithdrawalRecord[] {
  return items.flatMap((i) => (i.kind === "bridge.withdrawal" ? [i.record] : []))
}

/**
 * A migration is one exit (a withdrawal record with `intent: "migration"`) and one arrival (the
 * SIPA that exit pays), reported as one move of funds rather than a withdrawal and a deposit.
 */
function migrationMatcher(items: BridgeActivityItem[]): (item: BridgeActivityItem) => boolean {
  const arrivals = new Set(
    items.flatMap((i) =>
      i.kind === "bridge.withdrawal" && i.record.intent === "migration"
        ? [i.record.recipient.toLowerCase()]
        : [],
    ),
  )
  return (item) =>
    item.kind === "bridge.withdrawal"
      ? item.record.intent === "migration"
      : arrivals.has(item.record.sipaAddress.toLowerCase())
}

/**
 * Id of the live row for a record. Distinct from the terminal id (which is keyed per completed
 * deposit) so the two never collide: the live row is dismissed as the terminal one is created.
 */
function inflightSourceId(item: BridgeActivityItem): string {
  return item.kind === "bridge.withdrawal"
    ? `bridge:withdrawal:${item.record.localId.toLowerCase()}:inflight`
    : `bridge:sipaDeposit:${item.record.sipaAddress.toLowerCase()}:inflight`
}

function inflightInput(
  item: BridgeActivityItem,
  label: string,
  migration: boolean,
): CreateAppNotificationInput {
  const id = inflightSourceId(item)
  const withdrawal = item.kind === "bridge.withdrawal"
  return {
    id,
    producer: "bridge",
    domain: "bridge",
    sourceId: id,
    title: migration
      ? "Moving funds"
      : withdrawal
      ? item.record.source === "paylink"
        ? "Paylink withdrawal in progress"
        : "Withdrawal in progress"
      : "Deposit in progress",
    description: `${amountLabel(item, migration)} · ${label}`,
    timestampMs: item.record.startTime,
    systemIcon: withdrawal ? "arrow.up.right" : "arrow.down.left",
    severity: "info",
    pending: true,
    target: targetForItem(item),
  }
}

function groupInflightSourceId(group: WithdrawalGroup): string {
  return `bridge:withdrawal-group:${group.groupId.toLowerCase()}:inflight`
}

function groupInflightInput(group: WithdrawalGroup, label: string): CreateAppNotificationInput {
  const id = groupInflightSourceId(group)
  return {
    id,
    producer: "bridge",
    domain: "bridge",
    sourceId: id,
    title: "Withdrawal in progress",
    description: `${groupAmountLabel(group)} · ${label}`,
    timestampMs: Math.min(...group.records.map((r) => r.startTime)),
    systemIcon: "arrow.up.right",
    severity: "info",
    pending: true,
    target: withdrawalTarget(groupPrimary(group)),
  }
}

function bridgeNotificationSourceId(item: BridgeActivityItem, phase: TerminalBridgePhase): string {
  if (item.kind === "bridge.withdrawal") {
    return `bridge:withdrawal:${item.record.localId.toLowerCase()}:${phase}`
  }
  // A re-used SIPA claims more than once; key per inbox index so each
  // completed deposit notifies once.
  return `bridge:sipaDeposit:${item.record.sipaAddress.toLowerCase()}:${
    item.record.inboxIndex ?? ""
  }:${phase}`
}

function notificationTimestamp(item: BridgeActivityItem): number | undefined {
  return item.record.endTime
}

/**
 * The figure the push names. A withdrawal names the burn, the same figure its activity row carries;
 * a deposit names what credits the balance once the fee has come off. A migration moves the
 * wallet's dollars between versions, so it reads in dollars like its rows.
 */
function amountLabel(item: BridgeActivityItem, migration: boolean): string {
  const amount = item.kind === "bridge.withdrawal" ? item.record.amount : depositFigure(item.record)
  if (migration) return dollars(Number(amount))
  return tokenLabel(amount, item.record.tokenSymbol)
}

/** At cents like the activity row; a sweep is stamped at the deposit token's full precision. */
function tokenLabel(amount: string, symbol: string): string {
  const cents = formatUnits(parseUnits(amount, AMOUNT_MAX_DECIMALS), AMOUNT_MAX_DECIMALS)
  return `${cents} ${symbol}`
}

/** Both legs burn the same token, so the group names the total burned. */
function groupAmountLabel(group: WithdrawalGroup): string {
  return tokenLabel(withdrawalGroupAmount(group), groupPrimary(group).tokenSymbol)
}

/**
 * Net, except for a recovery: `recoverERC20` returns the whole balance with no fee taken, so its
 * gross is the figure.
 */
function depositFigure(record: SIPADepositRecord): string {
  const amounts = depositAmounts(record)
  return record.phase === "recovered" ? amounts.grossDisplay : amounts.netDisplay
}

function withdrawalTarget(record: WithdrawalRecord): BridgeNotificationTarget {
  return {
    type: "bridge.txDetail",
    bridgeKind: "withdrawal",
    sourceId: record.localId,
    l2TxHash: record.l2TxHash,
  }
}

function targetForItem(item: BridgeActivityItem): BridgeNotificationTarget {
  if (item.kind === "bridge.withdrawal") return withdrawalTarget(item.record)
  // Reuses the deposit target shape; the SIPA row is keyed by its address.
  return {
    type: "bridge.txDetail",
    bridgeKind: "deposit",
    sourceId: item.record.sipaAddress.toLowerCase(),
  }
}

function titleForItem(
  item: BridgeActivityItem,
  phase: TerminalBridgePhase,
  migration: boolean,
): string {
  if (migration) return phase === "done" ? "Migration complete" : "Migration failed"
  if (item.kind === "bridge.withdrawal") {
    const what = item.record.source === "paylink" ? "Paylink withdrawal" : "Withdrawal"
    return withdrawalTitle(what, item.record.phase === "recovered", phase)
  }
  if (item.record.phase === "recovered") return "Deposit recovered"
  return phase === "done" ? "Deposit complete" : "Deposit failed"
}

function withdrawalTitle(what: string, recovered: boolean, phase: TerminalBridgePhase): string {
  if (recovered) return `${what} recovered`
  return phase === "done" ? `${what} complete` : `${what} failed`
}

function descriptionForItem(
  item: BridgeActivityItem,
  phase: TerminalBridgePhase,
  migration: boolean,
): string {
  return settledDescription(
    phase,
    amountLabel(item, migration),
    item.record.phase === "recovered",
    item.kind === "bridge.withdrawal",
    item.record.error,
  )
}

function settledDescription(
  phase: TerminalBridgePhase,
  amountDisplay: string,
  recovered: boolean,
  withdrawal: boolean,
  error: string | undefined,
): string {
  if (phase === "done") {
    if (recovered) return `${amountDisplay} returned to your wallet`
    return withdrawal ? `${amountDisplay} sent to L1` : `${amountDisplay} arrived`
  }
  return error ?? "Tap to view details"
}

function iconForPhase(phase: TerminalBridgePhase): string {
  return phase === "done" ? "checkmark.circle.fill" : "exclamationmark.triangle.fill"
}

function severityForPhase(phase: TerminalBridgePhase): AppNotificationSeverity {
  return phase === "done" ? "success" : "error"
}

function inputForItem(
  item: BridgeActivityItem,
  phase: TerminalBridgePhase,
  migration: boolean,
): CreateAppNotificationInput {
  const id = bridgeNotificationSourceId(item, phase)
  return {
    id,
    producer: "bridge",
    domain: "bridge",
    sourceId: id,
    title: titleForItem(item, phase, migration),
    description: descriptionForItem(item, phase, migration),
    timestampMs: notificationTimestamp(item)!,
    systemIcon: iconForPhase(phase),
    severity: severityForPhase(phase),
    target: targetForItem(item),
  }
}

/** Keyed by the group's worst phase, so a funds leg sent again after a failure reports anew. */
function groupInput(
  group: WithdrawalGroup,
  worst: WithdrawalPhase,
  phase: TerminalBridgePhase,
): CreateAppNotificationInput {
  const recovered = worst === "recovered"
  const failed = groupLegs(group).find((r) => r.phase === "failed")
  // A funds leg sent again after a failure is a new record, so its failure reports anew.
  const id = `bridge:withdrawal-group:${group.groupId.toLowerCase()}:${worst}${
    failed ? `:${failed.localId.toLowerCase()}` : ""
  }`
  // Only what was recovered came back; a leg that paid out is not returned.
  const recoveredLegs = groupLegs(group).filter((r) => r.phase === "recovered")
  const amount = recovered
    ? groupAmountLabel({ ...group, legs: legsOf(recoveredLegs), records: recoveredLegs })
    : groupAmountLabel(group)
  return {
    id,
    producer: "bridge",
    domain: "bridge",
    sourceId: id,
    title: withdrawalTitle("Withdrawal", recovered, phase),
    description: settledDescription(phase, amount, recovered, true, failed?.error),
    timestampMs: withdrawalGroupTime(group),
    systemIcon: iconForPhase(phase),
    severity: severityForPhase(phase),
    target: withdrawalTarget(failed ?? groupPrimary(group)),
  }
}

export interface BridgeNotificationOptions {
  /**
   * Also mint a live row per in-flight record, retired when it settles. Opt-in: a retired row is
   * dismissed rather than deleted, so a client whose list does not filter `dismissedAt` would keep
   * it forever beside the completion row.
   */
  liveRows?: boolean
}

export class BridgeNotificationProducer implements NotificationProducer {
  private static instance: BridgeNotificationProducer | null = null
  private notifications: AppNotificationStore
  private runner: SnapshotNotificationProducer<ActivityItem>
  private liveRows: boolean
  private hasSeenBridgeItems = false
  readonly id = "bridge"

  constructor(
    feed: BridgeNotificationFeed,
    notifications: AppNotificationStore,
    options: BridgeNotificationOptions = {},
  ) {
    this.notifications = notifications
    this.liveRows = options.liveRows ?? false
    this.runner = new SnapshotNotificationProducer<ActivityItem>({
      id: this.id,
      feed,
      label: "BridgeNotificationProducer",
      process: (items, baselineMs) => this.process(items, baselineMs),
    })
  }

  static get(
    feed?: BridgeNotificationFeed,
    notifications?: AppNotificationStore,
    options?: BridgeNotificationOptions,
  ): BridgeNotificationProducer {
    if (!BridgeNotificationProducer.instance) {
      if (!feed || !notifications) {
        throw new Error(
          "First call to BridgeNotificationProducer.get() requires feed and notification store",
        )
      }
      BridgeNotificationProducer.instance = new BridgeNotificationProducer(
        feed,
        notifications,
        options,
      )
    }
    return BridgeNotificationProducer.instance
  }

  static resetForTests(): void {
    BridgeNotificationProducer.instance?.stop()
    BridgeNotificationProducer.instance = null
  }

  start(): void {
    this.runner.start()
  }

  stop(): void {
    this.runner.stop()
  }

  async flush(): Promise<void> {
    await this.runner.flush()
  }

  /**
   * Live rows for everything still in flight, and a dismiss for every live row that no longer is.
   * The survivor set is read back off the store rather than tracked in memory, so a row left behind
   * by a previous page load is retired too.
   */
  private async syncLiveRows(
    items: BridgeActivityItem[],
    isMigration: (item: BridgeActivityItem) => boolean,
    groups: WithdrawalGroup[],
  ): Promise<void> {
    // Preserve restored rows during initial loading. Once records have appeared, an empty
    // snapshot means the last record was removed (for example, a cancelled withdrawal).
    if (items.length) this.hasSeenBridgeItems = true
    if (!this.hasSeenBridgeItems) return
    await this.notifications.load()
    // No baseline gate: a deposit that started before this session is still worth a live row.
    const live: CreateAppNotificationInput[] = []
    for (const item of items) {
      if (isGroupedLeg(item)) continue
      const migration = isMigration(item)
      const label = inflightLabel(item, migration)
      if (label) live.push(inflightInput(item, label, migration))
    }
    for (const group of groups) {
      const label = groupInflightLabel(group)
      if (label) live.push(groupInflightInput(group, label))
    }
    const stillFlying = new Set(live.map((input) => input.id))
    for (const input of live) {
      try {
        await this.notifications.upsert(input)
      } catch (err) {
        logger.warn("[BridgeNotificationProducer] failed to update in-flight notification:", err)
      }
    }
    for (const entry of this.notifications.list()) {
      if (entry.producer !== "bridge" || !entry.pending || stillFlying.has(entry.id)) continue
      await this.notifications.dismiss(entry.id).catch(() => {})
    }
  }

  private async process(items: ActivityItem[], baseline: number): Promise<void> {
    const bridgeItems = items.filter(isBridgeActivityItem)
    const isMigration = migrationMatcher(bridgeItems)
    const groups = withdrawalGroupsOf(withdrawalRecords(bridgeItems))
    if (this.liveRows) await this.syncLiveRows(bridgeItems, isMigration, groups)

    for (const item of bridgeItems) {
      if (isGroupedLeg(item)) continue
      const phase = terminalPhaseForItem(item)
      if (!phase) continue
      const migration = isMigration(item)
      // A migration's exit is half of one move; its arrival reports the move.
      if (migration && item.kind === "bridge.withdrawal" && phase === "done") continue

      const endTime = notificationTimestamp(item)
      if (endTime == null) {
        logger.warn("[BridgeNotificationProducer] terminal bridge record missing endTime:", {
          kind: item.kind,
          phase,
          id: item.kind === "bridge.withdrawal" ? item.record.localId : item.record.sipaAddress,
        })
        continue
      }
      if (endTime < baseline) continue

      try {
        await this.notifications.createIfAbsent(inputForItem(item, phase, migration))
      } catch (err) {
        logger.warn("[BridgeNotificationProducer] failed to create notification:", err)
      }
    }

    // A group reports once, when every leg has settled, under its worst leg's phase.
    for (const group of groups) {
      if (!isWithdrawalGroupTerminal(group)) continue
      const worst = worstWithdrawalPhase(group)
      const phase = withdrawalTerminalPhase(worst)
      if (!phase || withdrawalGroupTime(group) < baseline) continue
      try {
        await this.notifications.createIfAbsent(groupInput(group, worst, phase))
      } catch (err) {
        logger.warn("[BridgeNotificationProducer] failed to create notification:", err)
      }
    }
  }
}
