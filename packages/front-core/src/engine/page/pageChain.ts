/**
 * The page's chain core: its manifest facts, its L1 clients, each node's Aztec generation, the
 * deployments' resolver scans and the oxide env every onboarding rail builds. `openPage` builds
 * it once per page over the resolved config, so every front reads the same facts.
 */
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

/** The page's chain reads the wallet database keeps, beside the device's keys. */
export const CHAIN_READS_PREFIX = "webwallet.chain."

/** What a payer said to requesters from this device, whoever is signed in. */
export const PAYER_PREFIX = "webwallet.payer."

/** How long a signup's resolver operator is reused before the registry is read again. */
export const RESOLVER_OPERATOR_REUSE_MS = 5 * 60_000

type SourceRollupFacts = NonNullable<ChainFactsConfig["sourceRollups"]>[number]

/** What the page's chain core reads of the resolved config. */
export interface PageChainConfig
  extends Omit<ChainFactsConfig, "sourceRollups">,
    Omit<NodeGenerationsConfig, "sourceRollups"> {
  l1ChainId: number
  l1Chain: Chain
  l1RpcUrl: string
  /** The ClaimFPC a registration names as the name message's recipient. */
  claimFpcAddress?: string
  /** The retired rollups a sign-in admits: each one's manifest and node. */
  sourceRollups?: readonly (SourceRollupFacts & { nodeUrl: string })[]
  /**
   * Preview builds open the swap-backed withdrawal screens on a network without a swap stack.
   * Their quotes stay unavailable there, so nothing can be confirmed.
   */
  swapRouteShowcase?: boolean
  /** The Ethereum mainnet RPC an ether.fi check reads where the L1 is another chain; a public one stands in when unset. */
  ethereumMainnetRpcUrl?: string
  /** The Optimism RPC an ether.fi check reads; a public one stands in when unset. */
  optimismRpcUrl?: string
}

/**
 * The largest request body the page's L1 transport sends. publicnode, the production L1 RPC,
 * refuses a body over 1,000,000 bytes with a 503. This limit leaves 20% of room under that cap and
 * still holds a full 1000-call balance multicall of about 450 KB.
 */
export const L1_REQUEST_BODY_LIMIT = 800_000

const byteLength = (text: string) => new TextEncoder().encode(text).length

/**
 * `fetch` that sends a JSON-RPC batch over `L1_REQUEST_BODY_LIMIT` as several POSTs at once. The
 * transport batches every call of a tick, so a sync pass's body passes 1 MB from about 850 deposit
 * addresses. Calls stay in order, and a call larger than the limit goes alone. The answers return
 * as one batch. A POST that fails, or answers with anything but a batch, stands for the whole
 * batch, so the transport fails or retries every call as it would after one such POST.
 */
async function boundedBatchFetch(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
  const body = init?.body
  if (typeof body !== "string" || byteLength(body) <= L1_REQUEST_BODY_LIMIT)
    return fetch(input, init)
  const calls: unknown = JSON.parse(body)
  if (!Array.isArray(calls)) return fetch(input, init)
  const parts: string[][] = [[]]
  // An encoded batch is `[`, the calls joined by `,`, and `]`.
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

/** The transport every L1 client of the page reads through. */
export function l1Transport(config: Pick<PageChainConfig, "l1RpcUrl">) {
  return http(config.l1RpcUrl, { timeout: 15_000, batch: true, fetchFn: boundedBatchFetch })
}

/** One L1 public client over the configured chain and RPC. */
export function l1PublicClient(
  config: Pick<PageChainConfig, "l1Chain" | "l1RpcUrl">,
): PublicClient {
  return createPublicClient({
    chain: config.l1Chain,
    transport: l1Transport(config),
  }) as PublicClient
}

/** A client that reads ENS names on the configured L1, or null where its chain has no ENS registry. */
export function l1EnsClient(
  config: Pick<PageChainConfig, "l1Chain" | "l1RpcUrl">,
): PublicClient | null {
  return config.l1Chain.contracts?.ensUniversalResolver ? l1PublicClient(config) : null
}

/** An L1 client that folds the contract reads it is handed within 50 ms into one Multicall3 call. */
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
    // viem's default 1 KiB of calldata per batch holds six predictSIPA reads.
    batch: { multicall: { wait: 50, batchSize: 16_384 } },
  }) as PublicClient
}

/**
 * The L2 address a registration asks oxide's NamePortal to report the claimed name to: this
 * deployment's ClaimFPC, whose registration rail consumes that message. It is committed into the
 * registration intent, so it is also part of the derived SIPA address — every path that re-derives
 * one (claim, sweep, seed, resume) reads it from here so they all reproduce the same address.
 *
 * A registration that named nobody would succeed and emit no message, leaving the rail permanently
 * closed to the account with nothing to show why, so an absent address fails the claim instead.
 */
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

/** The oxide env plus the L1 client it was read through and the resolver it names. */
export interface OxideEnv {
  tuple: OxideEnvTuple
  env: ReturnType<typeof oxideEnvFromTuple>
  publicClient: PublicClient
  resolver: ResolverRecord
}

/** The oxide env plus the L1 client it was read through: the preamble every onboarding rail (claim, detection,
 * recovery) builds. */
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

/**
 * A Registry read of `tag`, over the page's cached manifest tuple or, when `fresh`, a refetched
 * one. `signIn` also resolves a tag one of the profile's retired rollups still holds.
 */
export type TagResolver = (
  tag: string,
  read: { fresh: boolean; signIn: boolean },
) => Promise<RegistryTagResolution>

/** The page's chain core: what every front's chain reads are built over. */
export interface PageChainCore
  extends ChainFacts,
    Pick<ChainReads, "scans" | "broadcasterArtifact"> {
  /** An L1 client over the page's chain and RPC. */
  l1Client(): PublicClient
  /** An L1 client that folds the contract reads it is handed into Multicall3 calls. */
  l1MulticallClient(): PublicClient
  /** The Aztec major version of each node the page's config names. */
  nodeGenerations: NodeGenerations
  /** The oxide env every onboarding rail builds. */
  oxideEnv: QueryEntry<OxideEnv>
  /** `tag`'s Registry resolution, read again on every call. */
  resolveTag: TagResolver
}

/**
 * The chain core over `config`, the L1 `client` its reads go through, the profile's class catalog
 * `resolve`, and `primed`, the demo's fixtures in place of the manifest. Each read is kept for the page unless its `stale` says
 * otherwise, and its next read reads a failed one again.
 */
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
    /** Kept for {@link RESOLVER_OPERATOR_REUSE_MS}: the resolver operator is reused that long. */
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
