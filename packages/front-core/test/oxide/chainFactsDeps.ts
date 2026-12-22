import { createPublicClient, http, type Address, type PublicClient } from "viem"
import { createPace } from "@obsidion/core/cadence"
import { memoryBackend, memoryStore, openDatabase, queries } from "../../src/engine"
import { createChainFacts, type ChainFactsConfig } from "../../src/oxide/chainFacts"
import type { ChainReadsDeps } from "../../src/oxide/chainReads"
import { deploymentScans } from "../../src/oxide/resolverOperatorRecords"

const profileUnread = () => Promise.reject(new Error("the config service is unreachable"))

export const chainDeps = (l1RpcUrl = "http://l1.test") => ({
  query: queries({
    pace: createPace(),
    visible: memoryStore(true).readonly,
    now: () => Date.now(),
  }),
  client: () => createPublicClient({ transport: http(l1RpcUrl, { batch: true }) }) as PublicClient,
  liveProfilePortal: profileUnread,
})

export const chainReadsDeps = (l1RpcUrl = "http://l1.test"): ChainReadsDeps => ({
  ...chainDeps(l1RpcUrl),
  now: () => Date.now(),
  bridgeChainClient: (chainId) => {
    throw new Error(`No bridge chain ${chainId} to read`)
  },
  ensClient: () => null,
  recordedRowToken: async ({ pinned }) => pinned.underlying as Address,
})

export const chainCore = (config: ChainFactsConfig, deps: ChainReadsDeps) => ({
  ...createChainFacts(config, { ...deps, liveProfilePortal: profileUnread }),
  scans: deploymentScans(deps.query, deps.client, openDatabase(memoryBackend())),
  broadcasterArtifact: () => Promise.reject(new Error("no broadcaster")),
})
