/**
 * PotInviteNotificationProducer — the invitation half of the pot and group lifecycle, read off
 * `RequestStorage`: an invite arriving, the pot a member was invited to being created, and the
 * creator's side of a member joining or declining.
 *
 * There is no event for any of this, so the producer subscribes to the store and re-reads the whole
 * snapshot on every write. The first read doubles as the startup reconciliation an event-driven
 * producer needs explicitly, so an invite that landed while the app was closed still surfaces.
 *
 * Nothing the viewer did is ever notified back to them. `direction` carries that: an invitee
 * accepting flips their own *incoming* row, and only *outgoing* rows are read for joins.
 */

import { parsePotInviteRequestId, parsePotLinkRequestId } from "../../potInviteId"
import { potKindOf, type PotKind } from "../../potKind"
import { sanitizePotName } from "../../potName"
import { normalizeGroupTag } from "../groups/ledgerTypes"
import type { PaymentRequest, RequestStorage } from "../../storages/RequestStorage"
import { logger } from "src/utils/logger"

import {
  AppNotificationStore,
  type AppNotificationTarget,
  type CreateAppNotificationInput,
} from "./AppNotificationStore"
import type { NotificationProducer } from "./NotificationProducer"
import { bucketBy, mintBatch, POT_ACTIVITY_WINDOW_MS } from "./potNotificationBatch"

const PRODUCER_ID = "potInvite"
const DOMAIN = "pot"

export interface PotInviteNotificationProducerOptions {
  notificationStore: AppNotificationStore
  requests: Pick<RequestStorage, "list" | "subscribe">
  /** The viewer's own tag, for the belt-and-braces own-action guard. Empty is tolerated. */
  myTag: () => string
  /** Test seam; defaults to `Date.now`. */
  now?: () => number
}

const kindWord = (kind: PotKind): string => (kind === "group" ? "group" : "pot")

/** The pot's name when it has one, else the wording that reads best without one. */
function label(row: PaymentRequest, fallback: (kind: PotKind) => string): string {
  return sanitizePotName(row.potName) ?? fallback(potKindOf(row))
}

function isInviteRow(row: PaymentRequest): boolean {
  return row.invite === "split-pot"
}

/** The pot or group a row's activity should open. A pot with no link yet opens the list. */
function subjectTarget(row: PaymentRequest, draftId: string | null): AppNotificationTarget {
  if (potKindOf(row) === "group" && draftId) return { type: "group.activity", groupId: draftId }
  return { type: "pot.activity" }
}

function fragmentOf(url: string): string | undefined {
  const at = url.indexOf("#")
  return at >= 0 && at < url.length - 1 ? url.slice(at + 1) : undefined
}

export class PotInviteNotificationProducer implements NotificationProducer {
  readonly id = PRODUCER_ID

  private static instance: PotInviteNotificationProducer | null = null

  static getOrCreate(opts: PotInviteNotificationProducerOptions): PotInviteNotificationProducer {
    if (!PotInviteNotificationProducer.instance) {
      PotInviteNotificationProducer.instance = new PotInviteNotificationProducer(opts)
    }
    return PotInviteNotificationProducer.instance
  }

  static resetForTests(): void {
    PotInviteNotificationProducer.instance?.stop()
    PotInviteNotificationProducer.instance = null
  }

  private readonly opts: PotInviteNotificationProducerOptions
  private readonly now: () => number
  private unsubscribe: (() => void) | null = null
  private processChain: Promise<void> = Promise.resolve()
  private absorbed = new Set<string>()

  constructor(opts: PotInviteNotificationProducerOptions) {
    this.opts = opts
    this.now = opts.now ?? Date.now
  }

  /** Subscribe and drain once. Idempotent. */
  start(): void {
    if (this.unsubscribe) return
    this.unsubscribe = this.opts.requests.subscribe(() => this.enqueue())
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

  private enqueue(): void {
    this.processChain = this.processChain.catch(() => undefined).then(() => this.drain())
  }

  private async drain(): Promise<void> {
    let rows: PaymentRequest[]
    try {
      rows = await this.opts.requests.list()
    } catch (err) {
      logger.warn("[PotInviteNotificationProducer] request read failed:", err)
      return
    }

    const me = normalizeGroupTag(this.opts.myTag())
    const cutoff = this.now() - POT_ACTIVITY_WINDOW_MS
    const recent = rows.filter((row) => row.createdAt >= cutoff)
    const mine = (row: PaymentRequest): boolean =>
      me.length > 0 && normalizeGroupTag(row.contactTag) === me

    const invites: CreateAppNotificationInput[] = []
    const created: CreateAppNotificationInput[] = []
    const joins: { draftId: string; input: CreateAppNotificationInput }[] = []
    const declines: { draftId: string; input: CreateAppNotificationInput }[] = []

    for (const row of recent) {
      if (mine(row)) continue

      if (isInviteRow(row) && row.direction === "incoming" && row.status === "pending") {
        invites.push(this.inviteInput(row))
        continue
      }

      if (row.direction === "incoming" && row.link && potKindOf(row) === "pot") {
        const draftId = parsePotLinkRequestId(row.id)
        const fragment = fragmentOf(row.link)
        if (draftId && fragment) created.push(this.createdInput(row, draftId, fragment))
        continue
      }

      if (isInviteRow(row) && row.direction === "outgoing") {
        const draftId = parsePotInviteRequestId(row.id)?.draftId ?? null
        if (row.status === "accepted") {
          joins.push({ draftId: draftId ?? row.id, input: this.joinInput(row, draftId) })
        } else if (row.status === "declined") {
          declines.push({ draftId: draftId ?? row.id, input: this.declineInput(row, draftId) })
        }
      }
    }

    const byTime = (a: CreateAppNotificationInput, b: CreateAppNotificationInput) =>
      a.timestampMs - b.timestampMs

    await this.mint(invites.sort(byTime), (items) => ({
      id: `pot:invites:${items[items.length - 1]!.id}`,
      producer: PRODUCER_ID,
      domain: DOMAIN,
      sourceId: "invites",
      title: "New invites",
      description: `You have ${items.length} invites waiting`,
      timestampMs: items[items.length - 1]!.timestampMs,
      systemIcon: "envelope",
      severity: "info",
      target: { type: "pot.activity" },
    }))

    await this.mint(created.sort(byTime), (items) => ({
      ...items[items.length - 1]!,
      id: `pot:created-batch:${items[items.length - 1]!.id}`,
      description: `${items.length} pots you joined are ready`,
    }))

    for (const [draftId, entries] of bucketBy(joins, (join) => join.draftId)) {
      const items = entries.map((entry) => entry.input).sort(byTime)
      await this.mint(items, (batch) => ({
        ...batch[batch.length - 1]!,
        id: `pot:joins:${draftId}:${batch[batch.length - 1]!.id}`,
        title: "Members joined",
        description: `${batch.length} members joined ${this.subjectOf(entries)}`,
      }))
    }

    for (const [draftId, entries] of bucketBy(declines, (decline) => decline.draftId)) {
      const items = entries.map((entry) => entry.input).sort(byTime)
      await this.mint(items, (batch) => ({
        ...batch[batch.length - 1]!,
        id: `pot:declines:${draftId}:${batch[batch.length - 1]!.id}`,
        title: "Invites declined",
        description: `${batch.length} members declined ${this.subjectOf(entries)}`,
      }))
    }
  }

  /** What a batch of same-pot rows is about, for the summary line. */
  private subjectOf(entries: { input: CreateAppNotificationInput }[]): string {
    return entries[0]?.input.sourceId ?? "your pot"
  }

  private mint(
    items: CreateAppNotificationInput[],
    summarize: (items: CreateAppNotificationInput[]) => CreateAppNotificationInput,
  ): Promise<void> {
    return mintBatch(this.opts.notificationStore, items, this.absorbed, summarize).catch((err) => {
      logger.warn("[PotInviteNotificationProducer] mint failed:", err)
    })
  }

  private inviteInput(row: PaymentRequest): CreateAppNotificationInput {
    const kind = potKindOf(row)
    const name = label(row, (k) => `a ${kindWord(k)}`)
    return {
      id: `pot:invite:${row.id}`,
      producer: PRODUCER_ID,
      domain: DOMAIN,
      sourceId: name,
      title: kind === "group" ? "Group invite" : "Pot invite",
      description: `@${row.contactTag} invited you to ${name}`,
      timestampMs: row.createdAt,
      systemIcon: "envelope",
      severity: "info",
      target: { type: "pot.invite", requestId: row.id },
    }
  }

  private createdInput(
    row: PaymentRequest,
    draftId: string,
    fragment: string,
  ): CreateAppNotificationInput {
    const name = label(row, () => "the pot")
    return {
      id: `pot:created:${draftId}`,
      producer: PRODUCER_ID,
      domain: DOMAIN,
      sourceId: name,
      title: "Pot ready",
      description: `@${row.contactTag} created ${name}`,
      timestampMs: row.createdAt,
      systemIcon: "checkmark.circle",
      severity: "info",
      target: { type: "pot.activity", fragment },
    }
  }

  private joinInput(row: PaymentRequest, draftId: string | null): CreateAppNotificationInput {
    const name = label(row, (k) => `your ${kindWord(k)}`)
    return {
      id: `pot:joined:${row.id}`,
      producer: PRODUCER_ID,
      domain: DOMAIN,
      sourceId: name,
      title: "Member joined",
      description: `@${row.contactTag} joined ${name}`,
      timestampMs: row.createdAt,
      systemIcon: "person.badge.plus",
      severity: "info",
      target: subjectTarget(row, draftId),
    }
  }

  private declineInput(row: PaymentRequest, draftId: string | null): CreateAppNotificationInput {
    const name = label(row, (k) => `your ${kindWord(k)}`)
    return {
      id: `pot:declined:${row.id}`,
      producer: PRODUCER_ID,
      domain: DOMAIN,
      sourceId: name,
      title: "Invite declined",
      description: `@${row.contactTag} declined ${name}`,
      timestampMs: row.createdAt,
      systemIcon: "person.badge.minus",
      severity: "info",
      target: subjectTarget(row, draftId),
    }
  }
}
