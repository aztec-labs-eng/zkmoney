/**
 * Copies payment-request rows between one account's installations over the account's XMTP
 * self-group. Rows live only in each device's storage, so without this a request link made on the
 * phone, or a request declined there, never reaches the laptop.
 *
 * - `requestSyncTask` sends every row the other installations do not hold as it is now.
 * - `RequestSync.process` merges a copy only when this account's own inbox sent it, so no other
 *   inbox writes the account's requests.
 */

import { z } from "zod"
import { REQUEST_SYNC_MAX_ROWS, REQUEST_SYNC_VERSION, type RequestSyncContent } from "@obsidion/sdk"

import type { Requests, StoredRequest } from "../engine/requests"
import { within, type TaskDef } from "../engine/runtime"

const StoredRequestSchema = z.object({
  id: z.string().min(1).max(130),
  contactTag: z.string().max(64),
  amount: z.number().finite(),
  asset: z.string().max(32),
  direction: z.enum(["outgoing", "incoming"]),
  status: z.enum(["pending", "declined", "cancelled", "paid"]),
  createdAt: z.number().finite(),
  note: z.string().max(1_000).optional(),
  kind: z.enum(["contact", "link"]).optional(),
  tokenAddress: z.string().max(130).optional(),
  amountAtomic: z.string().max(80).optional(),
  tokenDecimals: z.number().int().min(0).max(255).optional(),
  expiresAt: z.number().finite().optional(),
  networkId: z.string().max(130).optional(),
  requesterTag: z.string().max(64).optional(),
  requesterAddress: z.string().max(130).optional(),
  sipaAddress: z.string().max(130).optional(),
  sipaPreimage: z
    .object({ intentHash: z.string().max(130), recovery: z.string().max(130) })
    .optional(),
  remindedAt: z.number().finite().optional(),
  fulfillmentTxHash: z.string().max(130).optional(),
  unlisted: z.boolean().optional(),
  payerApproved: z.boolean().optional(),
  shortLink: z.string().max(512).optional(),
}) satisfies z.ZodType<StoredRequest, unknown>

// Parsing strips unknown keys, so a `StoredRequest` field missing here would never sync.
void (StoredRequestSchema.shape satisfies Record<keyof StoredRequest, unknown>)

export interface RequestSyncSender {
  sendRequestSync(content: RequestSyncContent): Promise<string>
}

export interface RequestSyncReceiveInput {
  content: RequestSyncContent
  /** The authenticated sender's inbox; absent when the transport cannot say. */
  senderInboxId?: string
}

/** Driver advances on accepted | ignored; holds only on deferred. */
export type RequestSyncStatus =
  | { status: "accepted"; merged: number }
  | { status: "ignored"; reason: "not-own-inbox" | "no-valid-rows" }
  | { status: "deferred"; reason: "store-write-failure" }

export type RequestSyncLogger = {
  warn(message: string, context?: Record<string, unknown>): void
}

export class RequestSync {
  constructor(
    private readonly requests: Pick<Requests, "merge">,
    /** This account's inbox id; null until the client knows it. */
    private readonly ownInboxId: () => string | null,
    private readonly logger: RequestSyncLogger = { warn: () => undefined },
  ) {}

  async process({ content, senderInboxId }: RequestSyncReceiveInput): Promise<RequestSyncStatus> {
    const own = this.ownInboxId()
    if (!own || !senderInboxId || senderInboxId !== own) {
      return { status: "ignored", reason: "not-own-inbox" }
    }
    const rows: StoredRequest[] = []
    for (const raw of content.requests) {
      const parsed = StoredRequestSchema.safeParse(raw)
      if (parsed.success) rows.push(parsed.data)
      else this.logger.warn("[RequestSync] invalid row skipped", { error: parsed.error.message })
    }
    if (rows.length === 0) return { status: "ignored", reason: "no-valid-rows" }
    try {
      await this.requests.merge(rows)
    } catch (cause) {
      this.logger.warn("[RequestSync] merge failed", { cause: String(cause) })
      return { status: "deferred", reason: "store-write-failure" }
    }
    return { status: "accepted", merged: rows.length }
  }
}

/** Longest one batch may take to send; one that takes longer fails the run, which backs off. */
export const REQUEST_SYNC_SEND_TIMEOUT_MS = 30_000

/**
 * Sends the rows the account's other installations lack, every 15 s while the page is visible. A
 * run with no live sender sends nothing; a failed send leaves its rows unsynced for the next run.
 */
export function requestSyncTask(deps: {
  requests: Pick<Requests, "ready" | "unsynced" | "markSynced">
  sender(): RequestSyncSender | null
}): TaskDef {
  return {
    id: "requestSync",
    cadence: 15_000,
    backoff: { baseMs: 15_000, maxMs: 15 * 60_000 },
    async run({ signal }) {
      await within(deps.requests.ready, "requestSync", { signal })
      const sender = deps.sender()
      if (!sender) return
      const rows = deps.requests.unsynced()
      for (let i = 0; i < rows.length; i += REQUEST_SYNC_MAX_ROWS) {
        const batch = rows.slice(i, i + REQUEST_SYNC_MAX_ROWS)
        const send = sender.sendRequestSync({
          version: REQUEST_SYNC_VERSION,
          requests: batch as unknown as Record<string, unknown>[],
        })
        await within(send, "requestSync", { ms: REQUEST_SYNC_SEND_TIMEOUT_MS, signal })
        await deps.requests.markSynced(batch)
      }
    },
  }
}
