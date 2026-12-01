/**
 * The page's chain core: its manifest facts, its L1 clients, each node's Aztec generation, the
 * deployments' resolver scans and the oxide env every onboarding rail builds. `openPage` builds
 * it once per page over the resolved config, so every front reads the same facts.
 */
import type { OxideEnvTuple } from "@obsidion/core/types"
import { requireNonZeroL1Address } from "@obsidion/core/oxide"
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
  readRegistrationFactoryAccepted,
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

/** How long a signup's resolver operator is reused before the registry is read again. */
export const RESOLVER_OPERATOR_REUSE_MS = 5 * 60_000
/** How long a controller's answer about a registration factory stands before it is read again. */
const REGISTRATION_FACTORY_CHECK_MS = 60_000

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

/** The transport every L1 client of the page reads through. */
export function l1Transport(config: Pick<PageChainConfig, "l1RpcUrl">) {
  return http(config.l1RpcUrl, { timeout: 15_000, batch: true })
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
  /** Whether the registry's live controller sweeps registration SIPAs from a factory: minting and
   *  the detection tick read it here, one read per factory a minute. */
  registrationFactoryAccepted: (factory: string) => QueryEntry<boolean>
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
  }: { query: QueryFactory; database: Database; client: () => PublicClient },
  resolve?: ContractServiceOptions["resolveClassArtifact"],
  primed?: PrimedReads,
): PageChainCore {
  const facts = createChainFacts(config, { query, client }, primed)
  const scans = deploymentScans(query, client, database.scoped(CHAIN_READS_PREFIX))
  /** Kept for {@link RESOLVER_OPERATOR_REUSE_MS}: the resolver operator is reused that long. */
  const oxideEnv = query<[], OxideEnv>("oxideEnv", {
    load: async (signal) => {
      const pinned = await facts.oxideTuple.read(signal)
      const publicClient = client()
      const record = await fetchSignupResolverRecord(scans, pinned)
      return oxideEnvOf(config, pinned, publicClient, record)
    },
    stale: RESOLVER_OPERATOR_REUSE_MS,
  })()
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
    oxideEnv,
    registrationFactoryAccepted: query<[string], boolean>("registrationFactoryAccepted", {
      load: async (factory, signal) => {
        const tuple = await facts.oxideTuple.read(signal)
        const registry = requireNonZeroL1Address(tuple.registry, "registry") as Address
        return readRegistrationFactoryAccepted(client(), registry, factory as Address)
      },
      stale: REGISTRATION_FACTORY_CHECK_MS,
    }),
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
