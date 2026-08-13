import { RequestStorage } from "@obsidion/front-core/dist/core/storages/RequestStorage.js"
import type { RequestDirection, RequestStatus } from "@obsidion/front-core/dist/core/storages/RequestStorage.js"
import { log } from "../log.ts"
import type { ResolvedConfig } from "../config.ts"
import { botStorage } from "../pipeline/fileStorage.ts"

export interface ListRequestsOptions {
  tag: string
  config: ResolvedConfig
  /** Filter by status; omit for all. */
  status?: RequestStatus
  /** Filter by direction; omit for all. */
  direction?: RequestDirection
}

/**
 * Print payment-request rows from the bot's local RequestStorage.
 * Incoming rows only appear after `listen` has received them.
 */
export async function runListRequests(opts: ListRequestsOptions): Promise<void> {
  const storage = botStorage(opts.config, opts.tag)
  const requests = new RequestStorage(storage)
  let rows = await requests.list()

  if (opts.status) rows = rows.filter((r) => r.status === opts.status)
  if (opts.direction) rows = rows.filter((r) => r.direction === opts.direction)

  rows.sort((a, b) => b.createdAt - a.createdAt)

  log.raw({
    kind: "requests",
    count: rows.length,
    requests: rows.map((r) => ({
      id: r.id,
      contactTag: r.contactTag,
      direction: r.direction,
      status: r.status,
      amount: r.amount,
      amountAtomic: r.amountAtomic ?? null,
      asset: r.asset,
      note: r.note ?? null,
      createdAt: new Date(r.createdAt).toISOString(),
      fulfillmentTxHash: r.fulfillmentTxHash ?? null,
    })),
  })
}
