import { createActivity } from "@obsidion/front-core/dist/engine/activity.js"
import {
  createRequests,
  resolveRequests,
  type RequestDirection,
  type RequestStatus,
} from "@obsidion/front-core/dist/engine/requests.js"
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
 * Print payment-request rows from the bot's local store, each paid once a transfer carrying its id
 * is stored. Incoming rows only appear after `listen` has received them.
 */
export async function runListRequests(opts: ListRequestsOptions): Promise<void> {
  const storage = botStorage(opts.config, opts.tag)
  const activity = createActivity({ kv: storage.kv, networkId: () => undefined })
  let rows = resolveRequests(createRequests(storage.kv).list.get(), {
    rows: activity.rows.get(),
    deposits: [],
  })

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
