/**
 * PotSignatureNotificationProducer — a proposal another member put up for approval: a payment, a
 * payout, a refund, a savings change.
 *
 * A proposal is one notification however many members sign it: the rows are grouped by their
 * proposal hash and the earliest foreign signer is credited, so a multisig pot collecting its
 * signatures reads as one event rather than one per co-signer. The viewer's own signature is never
 * an event, and the store marks it `mine` at the moment it is written.
 *
 * A pot's funding, its payout executing, and a post-expiry reclaim are read live from chain and
 * kept in no local store, so they are outside what this producer can see.
 */

import type { PotAction } from "@obsidion/sdk"
import { normalizeGroupTag } from "../groups/ledgerTypes"
import { sanitizePotName } from "../../potName"
import type { PotSignatureRow, PotSignatureStore } from "../../storages/PotSignatureStore"
import { logger } from "src/utils/logger"

import { AppNotificationStore, type CreateAppNotificationInput } from "./AppNotificationStore"
import type { NotificationProducer } from "./NotificationProducer"
import { bucketBy, mintBatch, POT_ACTIVITY_WINDOW_MS } from "./potNotificationBatch"

const PRODUCER_ID = "potSignature"
const DOMAIN = "pot"

const PROPOSAL_COPY: Record<PotAction, { title: string; what: string }> = {
  "pay": { title: "Payment proposed", what: "a payment from" },
  "close": { title: "Payout proposed", what: "a payout for" },
  "refund": { title: "Refund proposed", what: "a refund for" },
  "sweep": { title: "Payout proposed", what: "sending late money back from" },
  "savings-in": { title: "Savings move proposed", what: "a savings move for" },
  "savings-out": { title: "Savings move proposed", what: "a savings move for" },
  "savings-setting": { title: "Savings change proposed", what: "a savings change for" },
  "cancel": { title: "Cancel proposed", what: "cancelling a proposal in" },
}

/** One created pot as this device knows it. */
export interface PotNotificationContext {
  /** Escrow address — the key the signature store is grouped by. */
  potAddress: string
  /** The link fragment that reopens it. */
  fragment: string
  name?: string
}

export interface PotSignatureNotificationProducerOptions {
  notificationStore: AppNotificationStore
  signatures: Pick<PotSignatureStore, "list" | "subscribe">
  /** Pots this device holds a link for. Drives the startup pass and names each one. */
  pots: () => Promise<PotNotificationContext[]>
  /** The viewer's own tag. Nothing they signed is ever notified back to them. */
  myTag: () => string
  /** Test seam; defaults to `Date.now`. */
  now?: () => number
}

export class PotSignatureNotificationProducer implements NotificationProducer {
  readonly id = PRODUCER_ID

  private static instance: PotSignatureNotificationProducer | null = null

  static getOrCreate(
    opts: PotSignatureNotificationProducerOptions,
  ): PotSignatureNotificationProducer {
    if (!PotSignatureNotificationProducer.instance) {
      PotSignatureNotificationProducer.instance = new PotSignatureNotificationProducer(opts)
    }
    return PotSignatureNotificationProducer.instance
  }

  static resetForTests(): void {
    PotSignatureNotificationProducer.instance?.stop()
    PotSignatureNotificationProducer.instance = null
  }

  private readonly opts: PotSignatureNotificationProducerOptions
  private readonly now: () => number
  private unsubscribe: (() => void) | null = null
  private processChain: Promise<void> = Promise.resolve()
  private absorbed = new Set<string>()

  constructor(opts: PotSignatureNotificationProducerOptions) {
    this.opts = opts
    this.now = opts.now ?? Date.now
  }

  /** Subscribe and sweep every known pot once. Idempotent. */
  start(): void {
    if (this.unsubscribe) return
    this.unsubscribe = this.opts.signatures.subscribe((potAddress) => this.enqueue(potAddress))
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

  private enqueue(potAddress?: string): void {
    this.processChain = this.processChain.catch(() => undefined).then(() => this.drain(potAddress))
  }

  private async drain(potAddress?: string): Promise<void> {
    let pots: PotNotificationContext[]
    try {
      pots = await this.opts.pots()
    } catch (err) {
      logger.warn("[PotSignatureNotificationProducer] pot read failed:", err)
      return
    }

    const wanted = potAddress?.toLowerCase()
    for (const pot of pots) {
      if (wanted && pot.potAddress.toLowerCase() !== wanted) continue
      await this.processPot(pot)
    }
  }

  private async processPot(pot: PotNotificationContext): Promise<void> {
    const me = normalizeGroupTag(this.opts.myTag())

    let rows: PotSignatureRow[]
    try {
      rows = await this.opts.signatures.list(pot.potAddress)
    } catch (err) {
      logger.warn("[PotSignatureNotificationProducer] signature read failed:", err)
      return
    }

    const cutoff = this.now() - POT_ACTIVITY_WINDOW_MS
    const name = sanitizePotName(pot.name) ?? "your pot"
    // A proposal the viewer already approved is not waiting on them.
    const approved = new Set(rows.filter((r) => r.mine).map((r) => r.proposalHash.toLowerCase()))
    const foreign = rows.filter(
      (row) =>
        !row.mine &&
        !approved.has(row.proposalHash.toLowerCase()) &&
        row.receivedAt >= cutoff &&
        (me.length === 0 || normalizeGroupTag(row.senderTag ?? "") !== me),
    )

    const proposals: CreateAppNotificationInput[] = []
    for (const [hash, signatures] of bucketBy(foreign, (row) => row.proposalHash.toLowerCase())) {
      const first = [...signatures].sort((a, b) => a.receivedAt - b.receivedAt)[0]!
      const who = normalizeGroupTag(first.senderTag ?? "")
      const copy = PROPOSAL_COPY[first.proposal.action] ?? PROPOSAL_COPY.close
      proposals.push({
        id: `pot:proposal:${pot.potAddress.toLowerCase()}:${hash}`,
        producer: PRODUCER_ID,
        domain: DOMAIN,
        sourceId: pot.potAddress.toLowerCase(),
        title: copy.title,
        description: who
          ? `@${who} proposed ${copy.what} ${name}`
          : `A proposal is waiting in ${name}`,
        timestampMs: first.receivedAt,
        systemIcon: "signature",
        severity: "info",
        target: { type: "pot.activity", fragment: pot.fragment },
      })
    }

    proposals.sort((a, b) => a.timestampMs - b.timestampMs)
    await mintBatch(this.opts.notificationStore, proposals, this.absorbed, (items) => {
      const newest = items[items.length - 1]!
      return {
        ...newest,
        id: `pot:proposals:${pot.potAddress.toLowerCase()}:${newest.id}`,
        title: "Proposals waiting",
        description: `${items.length} proposals are waiting on you in ${name}`,
      }
    }).catch((err) => {
      logger.warn("[PotSignatureNotificationProducer] mint failed:", err)
    })
  }
}
