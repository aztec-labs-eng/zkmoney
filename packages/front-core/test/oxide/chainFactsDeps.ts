import { createPublicClient, http, type Address, type PublicClient } from "viem"
import { createPace } from "@obsidion/core/cadence"
import { memoryBackend, memoryStore, openDatabase, queries } from "../../src/engine"
import type { ChainReadsDeps } from "../../src/oxide/chainReads"

/**
 * A page's chain deps: a query factory over its own timers, always visible, and an L1 client at
 * `l1RpcUrl` that batches its calls, as the wallet's does.
 */
export const chainDeps = (l1RpcUrl = "http://l1.test") => ({
  query: queries({
    pace: createPace(),
    visible: memoryStore(true).readonly,
    now: () => Date.now(),
  }),
  client: () => createPublicClient({ transport: http(l1RpcUrl, { batch: true }) }) as PublicClient,
})

/**
 * The chain reads' deps over {@link chainDeps}: an in-memory database, no bridge chain, no ENS, no
 * broadcaster, and a recorded SIPA settling on the pinned bridge's underlying token.
 */
export const chainReadsDeps = (l1RpcUrl = "http://l1.test"): ChainReadsDeps => ({
  ...chainDeps(l1RpcUrl),
  now: () => Date.now(),
  database: openDatabase(memoryBackend()),
  bridgeChainClient: (chainId) => {
    throw new Error(`No bridge chain ${chainId} to read`)
  },
  ensClient: () => null,
  broadcasterArtifact: () => Promise.reject(new Error("no broadcaster")),
  recordedRowToken: async ({ pinned }) => pinned.underlying as Address,
})
