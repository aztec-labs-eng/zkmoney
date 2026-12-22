import { formatUnits } from "viem"
import {
  createTransfers,
  type RequestDirection,
  type RequestStatus,
} from "@obsidion/front-core/headless"
import { log } from "../log.ts"
import type { ResolvedConfig } from "../config.ts"
import { botStorage } from "../pipeline/fileStorage.ts"
import { botRequests } from "../pipeline/mount.ts"

export interface ListRequestsOptions {
  tag: string
  config: ResolvedConfig
  status?: RequestStatus
  direction?: RequestDirection
}

export async function runListRequests(opts: ListRequestsOptions): Promise<void> {
  const storage = botStorage(opts.config, opts.tag)
  const transfers = createTransfers({ db: storage.db, now: Date.now })
  const { requests } = botRequests(storage.db, transfers)
  let rows = [...(await requests.all())]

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
      amount: formatUnits(BigInt(r.amountAtomic), r.tokenDecimals),
      amountAtomic: r.amountAtomic,
      asset: r.asset,
      note: r.note ?? null,
      createdAt: new Date(r.createdAt).toISOString(),
      fulfillmentTxHash: r.fulfillmentTxHash ?? null,
    })),
  })
}
