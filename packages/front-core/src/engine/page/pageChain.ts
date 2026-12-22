import type { OxideEnvTuple } from "@obsidion/core/types"
import { AztecAddress } from "@aztec-labs/stdlib/aztec-address"
import {
  getBroadcasterArtifact,
  MULTICALL3_ADDRESS,
  resolveInstanceArtifact,
  type ContractServiceOptions,
} from "@obsidion/sdk"
import {
  createPublicClient,
  http,
  type Address,
  type Chain,
  type Hex,
  type PublicClient,
} from "viem"
import {
  createChainFacts,
  type ChainFacts,
  type ChainFactsConfig,
  type PrimedReads,
} from "../../oxide/chainFacts"
import type { ChainReads } from "../../oxide/chainReads"
import {
  fetchSignupResolverRecord,
  oxideEnvFromTuple,
  resolveOxideAccountFactory,
} from "../../oxide/oxideRegistrationDeps"
import { resolveTagViaRegistry } from "../../oxide/registryTagResolution"
import { deploymentScans } from "../../oxide/resolverOperatorRecords"
import type { RegistryTagResolution } from "../../core/services/RegistryTagResolver"
import { WalletError } from "../errors"
import type { QueryEntry, QueryFactory } from "../runtime/query"
import type { Database } from "../store/database"
import {
  nodeGenerations,
  type NodeGenerations,
  type NodeGenerationsConfig,
} from "./nodeGenerations"

export const CHAIN_READS_PREFIX = "webwallet.chain."

export const PAYER_PREFIX = "webwallet.payer."

export const RESOLVER_OPERATOR_REUSE_MS = 5 * 60_000

type SourceRollupFacts = NonNullable<ChainFactsConfig["sourceRollups"]>[number]

export interface PageChainConfig
  extends Omit<ChainFactsConfig, "sourceRollups">,
    Omit<NodeGenerationsConfig, "sourceRollups"> {
  l1ChainId: number
  l1Chain: Chain
  l1RpcUrl: string
  claimFpcAddress?: string
  sourceRollups?: readonly (SourceRollupFacts & { nodeUrl: string })[]
  swapRouteShowcase?: boolean
  ethereumMainnetRpcUrl?: string
  optimismRpcUrl?: string
}

export const L1_REQUEST_BODY_LIMIT = 800_000

const byteLength = (text: string) => new TextEncoder().encode(text).length

async function boundedBatchFetch(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
  const body = init?.body
  if (typeof body !== "string" || byteLength(body) <= L1_REQUEST_BODY_LIMIT)
    return fetch(input, init)
  const calls: unknown = JSON.parse(body)
  if (!Array.isArray(calls)) return fetch(input, init)
  const parts: string[][] = [[]]
  let bytes = 2
  for (const call of calls) {
    const text = JSON.stringify(call)
    const size = byteLength(text)
    const part = parts[parts.length - 1]!
    if (part.length && bytes + 1 + size > L1_REQUEST_BODY_LIMIT) {
      parts.push([text])
      bytes = 2 + size
    } else {
      bytes += size + (part.length ? 1 : 0)
      part.push(text)
    }
  }
  const responses = await Promise.all(
    parts.map((part) => fetch(input, { ...init, body: `[${part.join(",")}]` })),
  )
  const refused = responses.find((response) => !response.ok)
  if (refused) return refused
  const answers = (await Promise.all(responses.map((response) => response.json()))) as unknown[]
  const odd = answers.find((answer) => !Array.isArray(answer))
  return new Response(JSON.stringify(odd ?? answers.flat()), {
    headers: { "Content-Type": "application/json" },
  })
}

export function l1Transport(config: Pick<PageChainConfig, "l1RpcUrl">) {
  return http(config.l1RpcUrl, { timeout: 15_000, batch: true, fetchFn: boundedBatchFetch })
}

export function l1PublicClient(
  config: Pick<PageChainConfig, "l1Chain" | "l1RpcUrl">,
): PublicClient {
  return createPublicClient({
    chain: config.l1Chain,
    transport: l1Transport(config),
  }) as PublicClient
}

export function l1MulticallClient(
  config: Pick<PageChainConfig, "l1Chain" | "l1RpcUrl">,
): PublicClient {
  const chain = {
    ...config.l1Chain,
    contracts: { ...config.l1Chain.contracts, multicall3: { address: MULTICALL3_ADDRESS } },
  }
  return createPublicClient({
    chain,
    transport: l1Transport(config),
    batch: { multicall: { wait: 50, batchSize: 16_384 } },
  }) as PublicClient
}

function namePortalRecipient(config: Pick<PageChainConfig, "claimFpcAddress">): Hex {
  if (!config.claimFpcAddress) {
    throw new WalletError(
      "config.invalid",
      "the config profile carries no claimFpc address — a registration would name no recipient " +
        "for the name message, and the sponsored rail would never admit this account",
    )
  }
  return config.claimFpcAddress as Hex
}

export type ResolverRecord = Awaited<ReturnType<typeof fetchSignupResolverRecord>>

export interface OxideEnv {
  tuple: OxideEnvTuple
  env: ReturnType<typeof oxideEnvFromTuple>
  publicClient: PublicClient
  resolver: ResolverRecord
}

export function oxideEnvOf(
  config: Pick<PageChainConfig, "l1ChainId" | "claimFpcAddress">,
  tuple: OxideEnvTuple,
  publicClient: PublicClient,
  resolver: ResolverRecord,
): OxideEnv {
  const env = oxideEnvFromTuple(tuple, {
    resolverOperator: resolver.owner as Address,
    l1ChainId: config.l1ChainId,
    accountFactory: resolveOxideAccountFactory({ tuple }),
    namePortalRecipient: namePortalRecipient(config),
  })
  return { tuple, env, publicClient, resolver }
}

export type TagResolver = (
  tag: string,
  read: { fresh: boolean; signIn: boolean },
) => Promise<RegistryTagResolution>

export interface PageChainCore
  extends ChainFacts,
    Pick<ChainReads, "scans" | "broadcasterArtifact"> {
  l1Client(): PublicClient
  l1MulticallClient(): PublicClient
  nodeGenerations: NodeGenerations
  oxideEnv: QueryEntry<OxideEnv>
  resolveTag: TagResolver
}

export function openPageChain(
  config: PageChainConfig,
  {
    query,
    database,
    client,
    liveProfilePortal,
  }: {
    query: QueryFactory
    database: Database
    client: () => PublicClient
    liveProfilePortal: () => Promise<string>
  },
  resolve?: ContractServiceOptions["resolveClassArtifact"],
  primed?: PrimedReads,
): PageChainCore {
  const facts = createChainFacts(config, { query, client, liveProfilePortal }, primed)
  const scans = deploymentScans(query, client, database.scoped(CHAIN_READS_PREFIX))
  return {
    ...facts,
    l1Client: client,
    l1MulticallClient: () => l1MulticallClient(config),
    nodeGenerations: nodeGenerations(config, query),
    scans,
    broadcasterArtifact: (wallet, address, instance) =>
      resolveInstanceArtifact(
        instance ? { getContract: async () => instance } : wallet.node,
        typeof address === "string" ? AztecAddress.fromStringUnsafe(address) : address,
        getBroadcasterArtifact,
        resolve,
      ),
    oxideEnv: query<[], OxideEnv>("oxideEnv", {
      load: async (signal) => {
        const pinned = await facts.oxideTuple.read(signal)
        const publicClient = client()
        const record = await fetchSignupResolverRecord(scans, pinned)
        return oxideEnvOf(config, pinned, publicClient, record)
      },
      stale: RESOLVER_OPERATOR_REUSE_MS,
    })(),
    resolveTag: async (tag, { fresh, signIn }) =>
      resolveTagViaRegistry(tag, {
        publicClient: client(),
        manifestUrl: config.oxideProfile.manifestUrl,
        portal: config.oxideProfile.portal,
        network: config.network,
        expectedGitSha: config.oxideProfile.expectedGitSha,
        tuple: fresh ? undefined : await facts.oxideTuple.read(),
        retiredRollupVersions: signIn
          ? async () =>
              (await facts.retiredRollupSources.read()).map((source) => source.rollupVersion)
          : undefined,
      }),
  }
}
