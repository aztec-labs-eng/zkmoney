/**
 * PotActivityNotificationProducer — what changed in a pot between two reads of the chain: another
 * member's add, a payment the pot made, the payout or refund, the refund date passing. An add counts
 * once it is seen, before any credit. The viewer's own adds and runs are never an event. A deposit by
 * address is the bridge producer's, as any deposit is.
 */
import type { PotProposalWire } from "@obsidion/sdk"
import { logger } from "src/utils/logger"
import { money } from "src/utils/money"
import type { PotSignatureRow } from "../../storages/PotSignatureStore"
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
  /** How amounts in a pot read, in DAI also for a pot that saves. Defaults to the token's decimals. */
  money?: (snapshot: PotStatusSnapshot) => Promise<(atomic: bigint) => string>
  /** The signatures this device holds for a pot: what names a run. */
  proposals?: (potAddress: string) => Promise<PotSignatureRow[]>
  /** A payment in words, past tense: "paid @maya $600". */
  describe?: (
    snapshot: PotStatusSnapshot,
    proposal: PotProposalWire,
  ) => Promise<string | undefined> | string | undefined
  /** Whether this device ran anything on the pot since `sinceMs`. */
  ranHere?: (potAddress: string, sinceMs: number) => boolean
  /** Whether a payment pays the viewer, whose bell names it as it lands instead. */
  paysMe?: (snapshot: PotStatusSnapshot, proposal: PotProposalWire) => boolean
}

const ENDING_ACTIONS = new Set(["close", "refund"])

const total = (values: string[]) => values.reduce((a, v) => a + BigInt(v), 0n)

/** What a run moves: a payment's legs, a payout's shares, a refund's slots and extras. */
export function potProposalAmount(p: PotProposalWire): bigint {
  const out = BigInt(p.out?.amountAtomic ?? "0")
  if (p.action === "pay") return total(p.legs.map((l) => l.amountAtomic)) + out
  if (p.action === "refund") return BigInt(p.slotsTotal ?? "0") + total(p.shares)
  return total(p.shares) + out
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

  private async formatter(snapshot: PotStatusSnapshot): Promise<(atomic: bigint) => string> {
    const decimals = () => (atomic: bigint) => money(atomic, this.opts.decimals())
    return this.opts.money ? this.opts.money(snapshot).catch(decimals) : decimals()
  }

  /**
   * A first read has nothing to compare against: the pot is announced by its invite, not here. A pot
   * this device just learned of is seeded with an empty read, so its first real read is compared.
   */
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
      const fmt = await this.formatter(next)
      const funds: CreateAppNotificationInput[] = []
      const computed = previous.added !== undefined && next.added !== undefined
      // Under a cent is a saving pot's re-valued add, not money someone added.
      const cent = 10n ** BigInt(Math.max(this.opts.decimals() - 2, 0))
      for (let i = 0; i < next.memberCount; i++) {
        if (i === me) continue
        const before = addedBy(previous, i, computed)
        const after = addedBy(next, i, computed)
        if (after - before < cent) continue
        funds.push({
          ...base,
          id: `pot:fund:${pot}:${i}:${after}`,
          title: "Funds added",
          description: `${this.opts.who(next, i)} added ${fmt(after - before)} to ${name}`,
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

      const ended = !previous.settled && next.settled
      const acted = (next.approvedActions ?? 0) > (previous.approvedActions ?? Infinity)
      // A member's own run is not news to them.
      const mine = (ended || acted) && !!this.opts.ranHere?.(pot, previous.seenAt)
      const runs = mine ? [] : await this.runs(pot, previous, next)

      if (acted && !mine) {
        const pays = runs.filter((r) => r.action === "pay")
        const fallback = BigInt(next.potTotal) < BigInt(previous.potTotal)
        for (const pay of pays) {
          if (this.opts.paysMe?.(next, pay)) continue
          const what = await this.opts.describe?.(next, pay)
          await store.createIfAbsent({
            ...base,
            id: `pot:ran:${pot}:${pay.hash}`,
            title: "Payment sent",
            description: `${name} ${what ?? `paid ${fmt(potProposalAmount(pay))}`}`,
            timestampMs: next.seenAt,
            systemIcon: "arrow.up.right",
            severity: "info",
          })
        }
        if (!pays.length && !runs.length && fallback) {
          await store.createIfAbsent({
            ...base,
            id: `pot:actions:${pot}:${next.approvedActions}`,
            title: "Payment sent",
            description: `${name} sent a payment`,
            timestampMs: next.seenAt,
            systemIcon: "arrow.up.right",
            severity: "info",
          })
        }
      }

      if (ended && !mine) {
        // A payout still in a slot moves only on a member's tap.
        const waiting = next.pendingPayouts.length > 0
        const refunded = next.ended === "refunded"
        const ending = runs.find((r) => ENDING_ACTIONS.has(r.action))
        const amount = ending ? potProposalAmount(ending) : BigInt(previous.potTotal)
        const done =
          amount > 0n
            ? `${name} ${refunded ? "refunded" : "paid out"} ${fmt(amount)}`
            : refunded
            ? `${name} refunded everyone`
            : `${name} paid out`
        await store.createIfAbsent({
          ...base,
          id: `pot:settled:${pot}`,
          title: refunded ? "Pot refunded" : "Pot paid out",
          description: waiting ? `${done}. Tap to send the payouts` : done,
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
              ? `Tap Refund everyone to get your ${fmt(mine)} back from ${name}`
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

  /** Proposals that ran between the two reads, as this device knows them. */
  private async runs(
    pot: string,
    previous: PotStatusSnapshot,
    next: PotStatusSnapshot,
  ): Promise<(PotProposalWire & { hash: string })[]> {
    if (!previous.ran || !next.ran || !this.opts.proposals) return []
    const fresh = next.ran.filter((h) => !previous.ran!.includes(h))
    if (!fresh.length) return []
    const rows = await this.opts.proposals(pot).catch(() => [])
    return fresh.flatMap((hash) => {
      const row = rows.find((r) => r.proposalHash.toLowerCase() === hash)
      return row ? [{ ...row.proposal, hash }] : []
    })
  }
}
