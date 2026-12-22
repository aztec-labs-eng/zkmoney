import type { Address, PublicClient } from "viem"
import type { OxideEnvTuple } from "@obsidion/core/types"
import {
  readSipaResolverOperatorEvents,
  sipaResolverOperatorsOf,
  type SipaResolverOperatorEvent,
  type SipaResolverOperatorRecord,
} from "@obsidion/sdk"
import type { Database } from "../engine/store/database"
import { persistentStore } from "../engine/store/persistentStore"
import type { QueryFactory } from "../engine/runtime/query"
import { keyedService } from "../engine/runtime/service"
import { deploymentStartBlock } from "./deploymentScanRange"

export const RESOLVER_RECORDS_REUSE_MS = 5 * 60_000

export const OPERATOR_SCAN_REORG_MARGIN = 128n

export interface OperatorScan {
  id: string
  events: SipaResolverOperatorEvent[]
  through: bigint
}

export function deploymentScans(query: QueryFactory, client: () => PublicClient, db: Database) {
  const saved = keyedService("operatorScans", { retry: "manual" }, async () => {
    const store = persistentStore<OperatorScan>(db, {
      prefix: "scans/operatorRecords",
      version: 1,
      id: (scan) => scan.id,
      load: "all",
    })
    await store.ready
    return store
  })
  const records = query<[string | undefined, Address, bigint], SipaResolverOperatorRecord[]>(
    "operatorRecords",
    {
      load: async (chainId, registry, start, signal) => {
        const id = `${chainId ?? "?"}:${registry.toLowerCase()}:${start}`
        const publicClient = client()
        const [store, head] = await Promise.all([
          saved().ready(signal),
          publicClient.getBlockNumber({ cacheTime: 0 }),
        ])
        const scan = await store.get(id)
        const resume = scan ? scan.through + 1n - OPERATOR_SCAN_REORG_MARGIN : start
        const from = resume > start ? resume : start
        if (scan && head < from) return sipaResolverOperatorsOf(scan.events)
        const fresh = await readSipaResolverOperatorEvents(publicClient, registry, {
          fromBlock: from,
          toBlock: head,
        })
        const events = [...(scan?.events.filter((e) => e.blockNumber < from) ?? []), ...fresh]
        await store.put({ id, events, through: head })
        return sipaResolverOperatorsOf(events)
      },
      stale: RESOLVER_RECORDS_REUSE_MS,
    },
  )
  return {
    operatorRecords: (registry: Address, tuple: OxideEnvTuple) =>
      records(tuple.chainId, registry, deploymentStartBlock(tuple)),
  }
}

export type DeploymentScans = ReturnType<typeof deploymentScans>
