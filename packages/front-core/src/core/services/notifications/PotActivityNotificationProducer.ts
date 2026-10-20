/**
 * PotActivityNotificationProducer — what changed in a pot between two reads of the chain: another
 * member's add, the payout or refund, the refund date passing. An add counts once it is seen, before
 * any credit. The viewer's own adds are never an event. A deposit by address is the bridge
 * producer's, as any deposit is.
 */
import { logger } from "src/utils/logger"
import { money } from "src/utils/money"
import type { PotStatusSnapshot, PotStatusStore } from "../../storages/PotStatusStore"
import { sanitizePotName } from "../../potName"
import { AppNotificationStore, type CreateAppNotificationInput } from "./AppNotificationStore"
import type { NotificationProducer } from "./NotificationProducer"
import { mintBatch } from "./potNotificationBatch"

const PRODUCER_ID = "potActivity"
const DOMAIN = "pot"

export interface PotActivityNotificationProducerOptions {
  notificationStore: AppNotificationStore
  statuses: Pick<PotStatusStore, "subscribe">
  /** The viewer's roster slot in the pot; negative when they are not on it. */
  myIndex: (snapshot: PotStatusSnapshot) => number
  /** How a roster slot is named to the viewer. */
  who: (snapshot: PotStatusSnapshot, memberIndex: number) => string
  decimals: () => number
}

const sumBy = (rows: { memberIndex: number; amount: string }[], memberIndex: number) =>
  rows.filter((r) => r.memberIndex === memberIndex).reduce((a, r) => a + BigInt(r.amount), 0n)

/** What member `i` has added: the computed share when both reads carry it, else the credited rows. */
const addedBy = (s: PotStatusSnapshot, i: number, computed: boolean) =>
  computed ? BigInt(s.added![i] ?? "0") : sumBy(s.contributions, i)

export class PotActivityNotificationProducer implements NotificationProducer {
  readonly id = PRODUCER_ID
  private static instance: PotActivityNotificationProducer | null = null

  static getOrCreate(
    opts: PotActivityNotificationProducerOptions,
  ): PotActivityNotificationProducer {
    if (!PotActivityNotificationProducer.instance) {
      PotActivityNotificationProducer.instance = new PotActivityNotificationProducer(opts)
    }
    return PotActivityNotificationProducer.instance
  }

  static resetForTests(): void {
    PotActivityNotificationProducer.instance?.stop()
    PotActivityNotificationProducer.instance = null
  }

  private unsubscribe: (() => void) | null = null
  private chain: Promise<void> = Promise.resolve()
  private readonly absorbed = new Set<string>()

  constructor(private readonly opts: PotActivityNotificationProducerOptions) {}

  start(): void {
    if (this.unsubscribe) return
    this.unsubscribe = this.opts.statuses.subscribe((potAddress, previous, next) => {
      this.chain = this.chain
        .catch(() => undefined)
        .then(() => this.onChange(potAddress, previous, next))
    })
  }

  stop(): void {
    this.unsubscribe?.()
    this.unsubscribe = null
  }

  flush(): Promise<void> {
    return this.chain
  }

  private money(atomic: bigint): string {
    return money(atomic, this.opts.decimals())
  }

  /** A first read has nothing to compare against: the pot is announced by its invite, not here. */
  private async onChange(
    potAddress: string,
    previous: PotStatusSnapshot | null,
    next: PotStatusSnapshot,
  ): Promise<void> {
    if (!previous) return
    const store = this.opts.notificationStore
    const pot = potAddress.toLowerCase()
    const name = sanitizePotName(next.name) ?? "your pot"
    const me = this.opts.myIndex(next)
    const target = { type: "pot.activity" as const, fragment: next.fragment }
    const base = { producer: PRODUCER_ID, domain: DOMAIN, sourceId: pot, target }
    try {
      const funds: CreateAppNotificationInput[] = []
      const computed = previous.added !== undefined && next.added !== undefined
      for (let i = 0; i < next.memberCount; i++) {
        if (i === me) continue
        const before = addedBy(previous, i, computed)
        const after = addedBy(next, i, computed)
        if (after <= before) continue
        funds.push({
          ...base,
          id: `pot:fund:${pot}:${i}:${after}`,
          title: "Funds added",
          description: `${this.opts.who(next, i)} added ${this.money(after - before)} to ${name}`,
          timestampMs: next.seenAt,
          systemIcon: "plus.circle",
          severity: "info",
        })
      }
      await mintBatch(store, funds, this.absorbed, (items) => ({
        ...items[items.length - 1]!,
        id: `pot:funds:${pot}:${next.seenAt}`,
        description: `${items.length} members added funds to ${name}`,
      }))

      if (!previous.settled && next.settled) {
        // A payout still in a slot moves only on a member's tap.
        const waiting = next.pendingPayouts.length > 0
        const refunded = next.ended === "refunded"
        await store.createIfAbsent({
          ...base,
          id: `pot:settled:${pot}`,
          title: refunded ? "Pot refunded" : "Pot paid out",
          description: waiting
            ? "Payouts are waiting. Tap to send them"
            : refunded
            ? `${name} refunded everyone`
            : `${name} paid out`,
          timestampMs: next.seenAt,
          systemIcon: "checkmark.circle.fill",
          severity: "success",
        })
      }

      // Only a pot that refunds a missed goal has a refund date; 0 means none. Each read is judged
      // at its own time, since the date itself never changes.
      const expired = (s: PotStatusSnapshot) =>
        !s.settled &&
        BigInt(s.expiresAt) > 0n &&
        BigInt(Math.floor(s.seenAt / 1000)) > BigInt(s.expiresAt)
      if (!expired(previous) && expired(next)) {
        // What comes back: what was added, less approved payments.
        const share = me >= 0 ? next.added?.[me] ?? next.slots?.[me] : undefined
        const mine = share !== undefined ? BigInt(share) : sumBy(next.contributions, me)
        await store.createIfAbsent({
          ...base,
          id: `pot:expired:${pot}`,
          title: "Refund date passed",
          description:
            mine > 0n
              ? `Tap Refund everyone to get your ${this.money(mine)} back from ${name}`
              : `Tap Refund everyone in ${name}`,
          timestampMs: next.seenAt,
          systemIcon: "clock",
          severity: "info",
        })
      }
    } catch (err) {
      logger.warn("[PotActivityNotificationProducer] mint failed:", err)
    }
  }
}
