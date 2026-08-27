/**
 * GroupLedgerNotificationProducer — what other members do to a group's shared ledger: a cost
 * recorded, a cost retracted, a settle-up round proposed, and a settlement transfer that landed on
 * the viewer.
 *
 * The ledger re-ingests on every XMTP sync and local writes go through the same store as remote
 * ones, so two guards carry the weight. Every entry is keyed on the record's own identity, so a
 * re-ingest can never mint a second row; and every candidate is compared against the viewer's tag,
 * because the store cannot tell the producer who wrote a row it is merely replaying.
 *
 * A round is one notification, not one per edge — the viewer is told what they owe, once, however
 * many transfers the plan splits it into.
 *
 * The roster and the viewer's tag live above this layer, so both arrive as injected readers.
 */

import { normalizeGroupTag, type GroupExpense } from "../groups/ledgerTypes"
import { memberSettlementEdges, settledEdgeKey } from "../groups/settlementPlan"
import { sanitizePotName } from "../../potName"
import type { GroupLedgerStore, GroupLedgerView } from "../../storages/GroupLedgerStore"
import { money } from "src/utils/money"
import { logger } from "src/utils/logger"

import {
  AppNotificationStore,
  type CreateAppNotificationInput,
  type GroupActivityNotificationTarget,
} from "./AppNotificationStore"
import type { NotificationProducer } from "./NotificationProducer"
import { mintBatch, POT_ACTIVITY_WINDOW_MS } from "./potNotificationBatch"

const PRODUCER_ID = "groupLedger"
const DOMAIN = "group"

/** One group as this device knows it. */
export interface GroupNotificationContext {
  groupId: string
  name?: string
}

export interface GroupLedgerNotificationProducerOptions {
  notificationStore: AppNotificationStore
  ledger: Pick<GroupLedgerStore, "list" | "subscribe">
  /** Groups this device belongs to. Drives the startup pass and names each one. */
  groups: () => Promise<GroupNotificationContext[]>
  /** The viewer's own tag. Nothing they recorded is ever notified back to them. */
  myTag: () => string
  /** Decimals of the group token, for the money copy. */
  decimals: () => number
  /** Test seam; defaults to `Date.now`. */
  now?: () => number
}

export class GroupLedgerNotificationProducer implements NotificationProducer {
  readonly id = PRODUCER_ID

  private static instance: GroupLedgerNotificationProducer | null = null

  static getOrCreate(
    opts: GroupLedgerNotificationProducerOptions,
  ): GroupLedgerNotificationProducer {
    if (!GroupLedgerNotificationProducer.instance) {
      GroupLedgerNotificationProducer.instance = new GroupLedgerNotificationProducer(opts)
    }
    return GroupLedgerNotificationProducer.instance
  }

  static resetForTests(): void {
    GroupLedgerNotificationProducer.instance?.stop()
    GroupLedgerNotificationProducer.instance = null
  }

  private readonly opts: GroupLedgerNotificationProducerOptions
  private readonly now: () => number
  private unsubscribe: (() => void) | null = null
  private processChain: Promise<void> = Promise.resolve()
  private absorbed = new Set<string>()

  constructor(opts: GroupLedgerNotificationProducerOptions) {
    this.opts = opts
    this.now = opts.now ?? Date.now
  }

  /** Subscribe and sweep every known group once. Idempotent. */
  start(): void {
    if (this.unsubscribe) return
    this.unsubscribe = this.opts.ledger.subscribe((groupId) => this.enqueue(groupId))
    this.enqueue()
  }

  stop(): void {
    this.unsubscribe?.()
    this.unsubscribe = null
  }

  /** For test orchestration — drain pending enqueued work. */
  async flush(): Promise<void> {
    await this.processChain
  }

  private enqueue(groupId?: string): void {
    this.processChain = this.processChain.catch(() => undefined).then(() => this.drain(groupId))
  }

  private async drain(groupId?: string): Promise<void> {
    let groups: GroupNotificationContext[]
    try {
      groups = await this.opts.groups()
    } catch (err) {
      logger.warn("[GroupLedgerNotificationProducer] group read failed:", err)
      return
    }

    const wanted = groupId?.toLowerCase()
    for (const group of groups) {
      if (wanted && group.groupId.toLowerCase() !== wanted) continue
      await this.processGroup(group)
    }
  }

  private async processGroup(group: GroupNotificationContext): Promise<void> {
    const me = normalizeGroupTag(this.opts.myTag())
    if (me.length === 0) return

    let view: GroupLedgerView
    try {
      view = await this.opts.ledger.list(group.groupId)
    } catch (err) {
      logger.warn("[GroupLedgerNotificationProducer] ledger read failed:", err)
      return
    }

    const name = sanitizePotName(group.name) ?? "your group"
    const decimals = this.opts.decimals()
    const cutoff = this.now() - POT_ACTIVITY_WINDOW_MS
    const target: GroupActivityNotificationTarget = {
      type: "group.activity",
      groupId: group.groupId,
    }
    const base = (id: string, timestampMs: number) => ({
      id,
      producer: PRODUCER_ID,
      domain: DOMAIN,
      sourceId: group.groupId,
      timestampMs,
      target,
    })

    const costs = view.expenses
      .filter((e) => normalizeGroupTag(e.recordedBy) !== me && e.recordedAt >= cutoff)
      .map(
        (e): CreateAppNotificationInput => ({
          ...base(`group:expense:${group.groupId}:${e.id}`, e.recordedAt),
          title: "Cost added",
          description: `@${normalizeGroupTag(e.recordedBy)} added ${money(
            e.amount,
            decimals,
          )} to ${name}`,
          systemIcon: "plus.circle",
          severity: "info",
        }),
      )

    const voidedById = new Map<string, GroupExpense>(view.voided.map((e) => [e.id, e]))
    const removals: CreateAppNotificationInput[] = []
    for (const entry of view.voids) {
      const by = normalizeGroupTag(entry.recordedBy)
      if (by === me) continue
      const expense = voidedById.get(entry.expenseId)
      if (!expense) continue
      const at = entry.voidedAt ?? expense.recordedAt
      if (at < cutoff) continue
      removals.push({
        ...base(`group:void:${group.groupId}:${entry.expenseId}:${by}`, at),
        title: "Cost removed",
        description: `@${by} removed ${money(expense.amount, decimals)} from ${name}`,
        systemIcon: "minus.circle",
        severity: "info",
      })
    }

    const rounds: CreateAppNotificationInput[] = []
    for (const round of view.rounds) {
      if (normalizeGroupTag(round.proposedBy) === me) continue
      if (round.proposedAt < cutoff) continue
      const description = settleLine(round, me, decimals, name)
      if (!description) continue
      rounds.push({
        ...base(`group:round:${group.groupId}:${round.round}`, round.proposedAt),
        title: "Settle up",
        description,
        systemIcon: "arrow.left.arrow.right",
        severity: "info",
      })
    }

    const payments = view.settled
      .filter((edge) => {
        const to = normalizeGroupTag(edge.toTag)
        const from = normalizeGroupTag(edge.fromTag)
        return to === me && from !== me && (edge.settledAt ?? 0) >= cutoff
      })
      .map((edge): CreateAppNotificationInput => {
        const from = normalizeGroupTag(edge.fromTag)
        const key = settledEdgeKey({ round: edge.round ?? "", ...edge })
        return {
          ...base(`group:settled:${group.groupId}:${key}`, edge.settledAt ?? this.now()),
          title: "Payment received",
          description: `@${from} paid you ${money(edge.amount, decimals)} in ${name}`,
          systemIcon: "checkmark.circle",
          severity: "success",
        }
      })

    const byTime = (a: CreateAppNotificationInput, b: CreateAppNotificationInput) =>
      a.timestampMs - b.timestampMs

    await this.mint(costs.sort(byTime), (items) =>
      summary(
        items,
        `group:expenses:${group.groupId}`,
        "New costs",
        `${items.length} new costs in ${name}`,
      ),
    )
    await this.mint(removals.sort(byTime), (items) =>
      summary(
        items,
        `group:voids:${group.groupId}`,
        "Costs removed",
        `${items.length} costs removed from ${name}`,
      ),
    )
    await this.mint(rounds.sort(byTime), (items) =>
      summary(
        items,
        `group:rounds:${group.groupId}`,
        "Settle up",
        `${items.length} settle-up rounds need you in ${name}`,
      ),
    )
    await this.mint(payments.sort(byTime), (items) =>
      summary(
        items,
        `group:payments:${group.groupId}`,
        "Payments received",
        `${items.length} settlement payments landed in ${name}`,
      ),
    )
  }

  private mint(
    items: CreateAppNotificationInput[],
    summarize: (items: CreateAppNotificationInput[]) => CreateAppNotificationInput,
  ): Promise<void> {
    return mintBatch(this.opts.notificationStore, items, this.absorbed, summarize).catch((err) => {
      logger.warn("[GroupLedgerNotificationProducer] mint failed:", err)
    })
  }
}

/** The collapsed form of a run of same-kind entries, keyed on the newest one it stands for. */
function summary(
  items: CreateAppNotificationInput[],
  idPrefix: string,
  title: string,
  description: string,
): CreateAppNotificationInput {
  const newest = items[items.length - 1]!
  return { ...newest, id: `${idPrefix}:${newest.id}`, title, description }
}

/**
 * The viewer's own side of a round, in one line. `null` when the plan does not touch them, which is
 * the answer that keeps a settlement between two other members silent.
 */
function settleLine(
  round: Parameters<typeof memberSettlementEdges>[0],
  me: string,
  decimals: number,
  name: string,
): string | null {
  const edges = memberSettlementEdges(round, me)
  const owe = edges.filter((edge) => edge.direction === "owe")
  const owed = edges.filter((edge) => edge.direction === "owed")
  const total = (rows: typeof edges) => rows.reduce((sum, edge) => sum + edge.amount, 0n)

  if (owe.length === 1) {
    return `You owe @${owe[0]!.counterpartyTag} ${money(owe[0]!.amount, decimals)} in ${name}`
  }
  if (owe.length > 1) {
    return `You owe ${money(total(owe), decimals)} across ${owe.length} payments in ${name}`
  }
  if (owed.length === 1) {
    return `@${owed[0]!.counterpartyTag} owes you ${money(owed[0]!.amount, decimals)} in ${name}`
  }
  if (owed.length > 1) {
    return `${owed.length} members owe you ${money(total(owed), decimals)} in ${name}`
  }
  return null
}
