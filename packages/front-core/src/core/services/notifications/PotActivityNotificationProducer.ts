/**
 * PotActivityNotificationProducer — what changed in a pot between two reads of the chain: another
 * member's contribution, the payout or refund, the refund date passing. The viewer's own
 * contributions are never an event. A deposit by address is the bridge producer's, as any deposit is.
 */
import { formatUnits } from "viem"
import { logger } from "src/utils/logger"
import type { PotStatusSnapshot, PotStatusStore } from "../../storages/PotStatusStore"
import { sanitizePotName } from "../../potName"
import { AppNotificationStore, type CreateAppNotificationInput } from "./AppNotificationStore"
import type { NotificationProducer } from "./NotificationProducer"
import { mintBatch } from "./potNotificationBatch"
import { dollars } from "./TransferReceiveNotificationProducer"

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
  now?: () => number
}

const sumBy = (rows: { memberIndex: number; amount: string }[], memberIndex: number) =>
  rows.filter((r) => r.memberIndex === memberIndex).reduce((a, r) => a + BigInt(r.amount), 0n)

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
  private readonly now: () => number

  constructor(private readonly opts: PotActivityNotificationProducerOptions) {
    this.now = opts.now ?? Date.now
  }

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
    return dollars(Number(formatUnits(atomic, this.opts.decimals())))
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
      for (let i = 0; i < next.memberCount; i++) {
        if (i === me) continue
        const before = sumBy(previous.contributions, i)
        const after = sumBy(next.contributions, i)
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
        // Payouts are pushed to each member; a share still credited is on its way.
        const mine = sumBy(next.pendingPayouts, me)
        const refunded = next.ended === "refunded"
        await store.createIfAbsent({
          ...base,
          id: `pot:settled:${pot}`,
          title: refunded ? "Pot refunded" : "Pot paid out",
          description:
            mine > 0n
              ? `Your ${this.money(mine)} from ${name} is on its way`
              : refunded
              ? `${name} refunded everyone`
              : `${name} paid out`,
          timestampMs: next.seenAt,
          systemIcon: "checkmark.circle.fill",
          severity: "success",
        })
      }

      // Only a pot that refunds a missed goal has a refund date; 0 means none.
      const nowSec = BigInt(Math.floor(this.now() / 1000))
      const expired = (s: PotStatusSnapshot) =>
        !s.settled && BigInt(s.expiresAt) > 0n && nowSec > BigInt(s.expiresAt)
      if (!expired(previous) && expired(next)) {
        // The slot is what comes back: what was added, less approved payments.
        const slot = me >= 0 ? next.slots?.[me] : undefined
        const mine = slot !== undefined ? BigInt(slot) : sumBy(next.contributions, me)
        await store.createIfAbsent({
          ...base,
          id: `pot:expired:${pot}`,
          title: "Refund date passed",
          description:
            mine > 0n
              ? `Your ${this.money(mine)} comes back from ${name}`
              : `${name} refunds everyone`,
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
