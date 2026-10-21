/**
 * The resolver-operator records a shared registry holds. Reading them scans the
 * registry's whole operator log history, so signup, SIPA discovery and migration share one scan
 * for a few minutes. A failed scan is never kept.
 */

import type { Address, PublicClient } from "viem"
import type { OxideEnvTuple } from "@obsidion/core/types"
import { fetchSipaResolverOperators, type SipaResolverOperatorRecord } from "@obsidion/sdk"

/** How long one scan answers for; a record written after it shows in the next. */
export const RESOLVER_RECORDS_REUSE_MS = 5 * 60_000

const scans = new Map<string, { at: number; records: Promise<SipaResolverOperatorRecord[]> }>()

/** Clears the cache - for testing only. */
export function resetResolverOperatorRecordsForTests(): void {
  scans.clear()
}

/**
 * Every operator the shared registry recorded, including registrations before this bridge deployed.
 * `scanHead` bounds a new scan. A reused scan answers with its original head.
 */
export function readResolverOperatorRecords(
  publicClient: PublicClient,
  registry: Address,
  tuple: OxideEnvTuple,
  scanHead?: bigint,
): Promise<SipaResolverOperatorRecord[]> {
  const key = `${tuple.chainId ?? "?"}:${registry.toLowerCase()}:${
    tuple.deployedAtBlock ?? tuple.deployedAt
  }`
  const known = scans.get(key)
  if (known && Date.now() - known.at <= RESOLVER_RECORDS_REUSE_MS) return known.records
  const head =
    scanHead === undefined
      ? publicClient.getBlockNumber({ cacheTime: 0 })
      : Promise.resolve(scanHead)
  const records = head.then((toBlock) =>
    fetchSipaResolverOperators(publicClient, registry, { fromBlock: 0n, toBlock }),
  )
  scans.set(key, { at: Date.now(), records })
  records.catch(() => {
    if (scans.get(key)?.records === records) scans.delete(key)
  })
  return records
}
