/**
 * PotSignatureNotificationProducer — a proposal another member put up for approval (a payment, a
 * payout, a refund), another member approving one the viewer proposed or approved, and a proposal
 * reaching its approvals.
 *
 * A proposal waiting on the viewer is one notification however many members sign it: the earliest
 * foreign signer is credited. The viewer's own signature is never an event, and the store marks it
 * `mine` at the moment it is written. What runs is read from chain: see the pot activity producer.
 */

import type { PotAction, PotProposalWire } from "@obsidion/sdk"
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
  pay: { title: "Payment proposed", what: "a payment from" },
  close: { title: "Payout proposed", what: "a payout for" },
  refund: { title: "Refund proposed", what: "a refund for" },
  sweep: { title: "Payout proposed", what: "sending late money back from" },
  cancel: { title: "Cancel proposed", what: "cancelling a proposal in" },
}

/** One created pot as this device knows it. */
export interface PotNotificationContext {
  /** Escrow address — the key the signature store is grouped by. */
  potAddress: string
  /** The link fragment that reopens it. */
  fragment: string
  name?: string
  /** Signatures a proposal needs; absent when unknown, and then nothing is called ready. */
  threshold?: number
  /** Only the creator's signature approves. */
  creatorOnly?: boolean
}

export interface PotSignatureNotificationProducerOptions {
  notificationStore: AppNotificationStore
  signatures: Pick<PotSignatureStore, "list" | "subscribe">
  /** Pots this device holds a link for. Drives the startup pass and names each one. */
  pots: () => Promise<PotNotificationContext[]>
  /** The viewer's own tag. Nothing they signed is ever notified back to them. */
  myTag: () => string
  /** A proposal in words, as a gerund: "paying @maya $600". */
  describe?: (
    pot: PotNotificationContext,
    proposal: PotProposalWire,
  ) => Promise<string | undefined> | string | undefined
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
    const foreignRow = (row: PotSignatureRow) =>
      !row.mine && (me.length === 0 || normalizeGroupTag(row.senderTag ?? "") !== me)
    const target = { type: "pot.activity" as const, fragment: pot.fragment }
    const base = { producer: PRODUCER_ID, domain: DOMAIN, sourceId: pot.potAddress.toLowerCase() }

    const proposals: CreateAppNotificationInput[] = []
    const approvals: CreateAppNotificationInput[] = []
    const ready: CreateAppNotificationInput[] = []
    for (const [hash, signatures] of bucketBy(rows, (row) => row.proposalHash.toLowerCase())) {
      const sorted = [...signatures].sort((a, b) => a.receivedAt - b.receivedAt)
      const proposal = sorted[0]!.proposal
      const copy = PROPOSAL_COPY[proposal.action] ?? PROPOSAL_COPY.close
      const what = await this.opts.describe?.(pot, proposal)
      const id = `${pot.potAddress.toLowerCase()}:${hash}`
      const completing = this.completing(pot, sorted)
      const mine = sorted.find((r) => r.mine)

      if (completing && !completing.mine && completing.receivedAt >= cutoff) {
        ready.push({
          ...base,
          id: `pot:ready:${id}`,
          title: "Ready to run",
          description: what
            ? `${what[0]!.toUpperCase()}${what.slice(1)} in ${name} has enough approvals`
            : `A proposal in ${name} has enough approvals`,
          timestampMs: completing.receivedAt,
          systemIcon: "checkmark.circle",
          severity: "success",
          target,
        })
      }

      if (mine) {
        // Approvals that came in after the viewer's own signature.
        for (const row of sorted.slice(1)) {
          if (!foreignRow(row) || row === completing) continue
          if (row.receivedAt < cutoff || row.receivedAt <= mine.receivedAt) continue
          const who = normalizeGroupTag(row.senderTag ?? "")
          approvals.push({
            ...base,
            id: `pot:approved:${id}:${row.memberIndex}`,
            title: "Approved",
            description: `${who ? `@${who}` : "A member"} approved ${
              what ?? `${copy.what} ${name}`
            }`,
            timestampMs: row.receivedAt,
            systemIcon: "signature",
            severity: "info",
            target,
          })
        }
        continue
      }

      // A proposal waiting on the viewer: not one they signed, nor one already approved.
      const first = sorted.find(foreignRow)
      if (!first || completing || first.receivedAt < cutoff) continue
      const who = normalizeGroupTag(first.senderTag ?? "")
      proposals.push({
        ...base,
        id: `pot:proposal:${id}`,
        title: copy.title,
        description: who
          ? `@${who} proposed ${copy.what} ${name}`
          : `A proposal is waiting in ${name}`,
        timestampMs: first.receivedAt,
        systemIcon: "signature",
        severity: "info",
        target,
      })
    }

    ready.sort((a, b) => a.timestampMs - b.timestampMs)
    await mintBatch(this.opts.notificationStore, ready, this.absorbed, (items) => ({
      ...items[items.length - 1]!,
      id: `pot:ready-batch:${pot.potAddress.toLowerCase()}:${items[items.length - 1]!.id}`,
      description: `${items.length} proposals in ${name} have enough approvals`,
    })).catch((err) => logger.warn("[PotSignatureNotificationProducer] mint failed:", err))
    approvals.sort((a, b) => a.timestampMs - b.timestampMs)
    await mintBatch(this.opts.notificationStore, approvals, this.absorbed, (items) => ({
      ...items[items.length - 1]!,
      id: `pot:approvals:${pot.potAddress.toLowerCase()}:${items[items.length - 1]!.id}`,
      description: `${items.length} new approvals in ${name}`,
    })).catch((err) => logger.warn("[PotSignatureNotificationProducer] mint failed:", err))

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

  /** The signature that gave the proposal its approvals, or undefined while it has too few. */
  private completing(
    pot: PotNotificationContext,
    sorted: PotSignatureRow[],
  ): PotSignatureRow | undefined {
    if (pot.creatorOnly) return sorted.find((r) => r.memberIndex === 0)
    if (!pot.threshold) return undefined
    const signers = new Set<number>()
    for (const row of sorted) {
      signers.add(row.memberIndex)
      if (signers.size >= pot.threshold) return row
    }
    return undefined
  }
}
