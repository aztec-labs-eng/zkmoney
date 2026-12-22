import type { Logger } from "@aztec-labs/foundation/log"

import { readAccountMetadataRegistry } from "@obsidion/l1-contracts/name_registry.js"
import { RESOLVER_SHARED_SECRET_HANDOVER_BYTES } from "@obsidion/l1-contracts/resolver_shared_secret.js"
import { readResolverSharedSecretHandovers } from "@obsidion/l1-contracts/resolver_shared_secret_events.js"

import { type Address, type PublicClient, size } from "viem"

import type { ResolverConfig } from "./config.js"
import type { ResolverStore } from "./resolver_store.js"

/** Blocks below the head the index stays, so it holds no block that a reorg is expected to replace. */
const INDEX_DEPTH_BLOCKS = 12n

/** One week of 12-second slots: how far below the index depth the first run of a registry and operator starts. */
const FIRST_RUN_BLOCKS = 50_400n

/** Blocks of one log query of the indexer. */
const INDEX_CHUNK_BLOCKS = 10_000n

/** How long a run starts new queries: well inside the indexer Lambda's 120 s timeout. The next run continues. */
const INDEX_RUN_BUDGET_MS = 90_000

/** How often the local gateway runs the indexer in its own process. */
const LOCAL_INDEX_INTERVAL_MS = 5_000

export type HandoverIndexDeps = {
  config: Pick<ResolverConfig, "nameRegistryAddress" | "operatorAddress">
  publicClient: PublicClient
  store: ResolverStore
  log: Logger
}

export type HandoverIndexOptions = {
  chunkBlocks?: bigint
  budgetMs?: number
  now?: () => number
}

/** What one indexer run did. */
export type HandoverIndexRun = {
  /** The AccountMetadataRegistry the NameRegistry points at, whose index the run extended. */
  registry: Address
  /** The first block the run read. */
  fromBlock: bigint
  /** The index's cursor after the run; undefined while the chain is shorter than the index depth. */
  cursor: bigint | undefined
  /** The handover events the run indexed. */
  handovers: number
  /** The events the run skipped because their bytes are not a handover's length. */
  skipped: number
  /** Whether the index reached `INDEX_DEPTH_BLOCKS` below the head. */
  caughtUp: boolean
}

/**
 * Extends the index of this operator's handovers in the AccountMetadataRegistry that the NameRegistry points at. It
 * reads `ResolverSharedSecretSealed` of the operator from the block after the cursor, or from `FIRST_RUN_BLOCKS` below
 * its target on the first run, up to `INDEX_DEPTH_BLOCKS` below the head, one chunk per query. Each chunk's handovers
 * and the cursor move in one store transaction, so the cursor never passes a handover the index lacks. It skips an
 * event whose bytes are not a handover's length, since the registry does not check them. It starts no chunk after
 * `budgetMs`.
 */
export async function indexHandovers(
  { config, publicClient, store, log }: HandoverIndexDeps,
  {
    chunkBlocks = INDEX_CHUNK_BLOCKS,
    budgetMs = INDEX_RUN_BUDGET_MS,
    now = Date.now,
  }: HandoverIndexOptions = {},
): Promise<HandoverIndexRun> {
  const startedAt = now()
  const operator = config.operatorAddress.toString() as Address
  const registry = await readAccountMetadataRegistry(
    publicClient,
    config.nameRegistryAddress.toString() as Address,
  )
  const [head, start] = await Promise.all([
    publicClient.getBlockNumber({ cacheTime: 0 }),
    store.readHandoverCursor(registry, operator),
  ])
  const target = head - INDEX_DEPTH_BLOCKS
  const firstBlock = target - FIRST_RUN_BLOCKS > 0n ? target - FIRST_RUN_BLOCKS : 0n
  const fromBlock = start === undefined ? firstBlock : start + 1n
  let cursor = start
  let next = fromBlock
  let handovers = 0
  let skipped = 0
  while (next <= target && now() - startedAt < budgetMs) {
    const toBlock = next + chunkBlocks - 1n < target ? next + chunkBlocks - 1n : target
    const sealed = await readResolverSharedSecretHandovers(publicClient, registry, operator, {
      fromBlock: next,
      toBlock,
    })
    const kept = sealed.filter(
      ({ handover }) => size(handover) === RESOLVER_SHARED_SECRET_HANDOVER_BYTES,
    )
    await store.writeHandovers(
      registry,
      operator,
      kept.map(({ user, ...handover }) => ({ account: user, ...handover })),
      toBlock,
    )
    cursor = toBlock
    next = toBlock + 1n
    handovers += kept.length
    skipped += sealed.length - kept.length
  }
  const run = { registry, fromBlock, cursor, handovers, skipped, caughtUp: next > target }
  // A run that moves no cursor logs at debug: the local gateway runs every few seconds.
  log[cursor === start ? "debug" : "info"]("indexed handovers", { ...run, head })
  return run
}

/**
 * Runs {@link indexHandovers} now and then every `intervalMs` after each run ends, until stopped. A failed run is
 * logged, and the next run retries it. The local gateway runs it so that local runs need no schedule.
 */
export function scheduleHandoverIndex(
  deps: HandoverIndexDeps,
  intervalMs = LOCAL_INDEX_INTERVAL_MS,
): { stop: () => Promise<void> } {
  let stopped = false
  let timer: NodeJS.Timeout | undefined
  let running: Promise<void> = Promise.resolve()
  const run = () => {
    running = indexHandovers(deps).then(
      () => {},
      (err) => deps.log.warn(`handover index run failed: ${(err as Error).message}`),
    )
    void running.then(() => {
      if (!stopped) {
        timer = setTimeout(run, intervalMs).unref()
      }
    })
  }
  run()
  return {
    stop: async () => {
      stopped = true
      clearTimeout(timer)
      await running
    },
  }
}
