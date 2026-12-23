import { WalletError } from "@obsidion/core/errors"
import {
  createPublicClient,
  erc20Abi,
  http,
  isAddressEqual,
  type Address,
  type Chain,
  type Hex,
  type PublicClient,
  type HttpTransportConfig,
  type Transport,
} from "viem"
import type { AztecNode } from "@aztec-labs/aztec.js/node"
import {
  deploymentMultiStepExecutor,
  type MultiStepExecutor,
  type SipaIntentName,
} from "@obsidion/core/oxide"
import type { OxideEnvTuple } from "@obsidion/core/types"
import {
  type BridgeOutProviderId,
  type RegisteredTeeSigner,
  type WithdrawalExecutor,
  type WithdrawalExecutorKind,
  donationSource,
  donationTally,
  type DonationTally,
  type DonationTotal,
  readEthUsd,
} from "@obsidion/sdk"
import {
  createChainReads,
  etherfiDeps,
  ethPayoutRail,
  l1PublicClient,
  l1Transport,
  type BridgeOutTracking,
  type ChainReads,
  type ChainReadsConfig,
  type DepositTokensConfig,
  type PageChainConfig,
  type Service,
  type TrackerRails,
  DEFAULT_PORTAL_CAPACITY_POLICY,
  DEPLOYMENT_TABLE_TTL_MS,
  fleetSignerConnector,
  keyedService,
  fixed,
  type BridgeInProvider,
  type BridgeInQuote,
  type BridgeInQuoteRequest,
  type L1AddressActivity,
  type RequestInlinePacket,
  type ScreeningVerdict,
  type PortalCapacityKey,
  type PageChainCore,
  type QueryEntry,
  type QueryFactory,
  type RegistryTagResolution,
  type TagResolver,
  type DepositTokens,
  type FoundPayDetails,
  type FoundSplit,
  depositQuotes,
  loadDepositTokens,
  recordedRowToken,
  type ArrivalGrid,
  activeCapacityKey,
  loadArrivalGrid,
  directPayout,
  type DirectPayout,
  etherfiVerdicts,
  type EtherfiAddressVerdict,
  simulateSwapForTuple,
  type ExecutorTerms,
  type SwapArgs,
  type SwapQuote,
  swapQuotes,
  type FasterWithdrawalQuote,
  trackerRails,
  withdrawalReads,
  assetMarkets,
  assetPrices,
  coinmarketcapMarket,
  defillamaPrices,
  spotPrices,
  type AssetMarketRead,
  type AssetPriceReads,
} from "@obsidion/front-core/headless"
import {
  bridgeInQueries,
  bridgeInSource,
  type BridgeChain,
  type BridgeProfile,
  type OriginTokenFacts,
} from "./deposit/bridgeChains"
import {
  acrossBridgeOut,
  bridgeOutQueries,
  type BridgeOutAsk,
  type BridgeOutChain,
  type BridgeOutChainProfile,
  type BridgeOutFacts,
  type BridgeOutPriced,
  type BridgeOutProfile,
  type WebBridgeOut,
} from "./withdraw/bridgeOutQuote"
import type { AccountlessResolveResult } from "./requests/accountlessRequest"
import { acrossBridge, bridgeChainFor, l1ChainFor, type AcrossChainProfile } from "./walletChains"
import { resolveTagViaRegistry } from "./contacts/registryResolution"

/** The profile's Across bridge, as the page's reads read it: its chains. */
export interface AcrossProfile extends BridgeProfile, BridgeOutProfile {
  chains: readonly (BridgeChain & BridgeOutChainProfile & AcrossChainProfile)[]
}

/** The page's resolved config, as far as its chain and its reads read it. */
export type PageReadsConfig = Pick<
  PageChainConfig,
  "network" | "oxideProfile" | "ethereumMainnetRpcUrl" | "optimismRpcUrl"
> &
  ChainReadsConfig &
  DepositTokensConfig & {
    /**
     * Base URL of the enclave fleet that co-signs every token's operations; `/rpc` is appended.
     * Empty means "use each deployment's manifest enclaveUrl verbatim".
     */
    enclaveUrl: string
    /**
     * Source node for each lowercase portal selected by supported profile history. A saved
     * old-network node replaces the node of every rollup a cutover left.
     */
    sourceRollupNodes?: ReadonlyMap<string, string>
    features: { across?: AcrossProfile }
    /** Where DefiLlama's coins API answers: the same-origin `/svc/prices` proxy on the web. */
    pricesUrl: string
    /** Where CoinMarketCap answers: the same-origin `/svc/market` proxy, which adds the key. */
    marketUrl: string
  }

/**
 * The page's manifest and chain reads, queries built once per page over its config: the engine's
 * {@link PageChainCore}, its {@link ChainReads} and the reads only the web wallet makes. A member
 * that takes arguments is a keyed read: it returns one entry per key.
 */
export interface PageChain extends PageChainCore, ChainReads {
  /** The capacity bucket new deposits of `rowToken`'s row fund, the pinned bridge's when unset. */
  capacityKey(rowToken?: string): QueryEntry<PortalCapacityKey>
  /** The terms of the withdrawal executor at `address`. */
  withdrawalExecutorAt(
    address: Address,
    kind?: WithdrawalExecutorKind,
  ): QueryEntry<WithdrawalExecutor>
  /** The executor a direct burn from the pinned deployment pays, and its terms. */
  activeWithdrawalExecutor: QueryEntry<DirectPayout>
  /** The executor a direct burn from the deployment a paylink in `token` was made on pays, and its terms. */
  paylinkExecutor(token: string): QueryEntry<DirectPayout>
  /** The deployment a paylink in `token` was made on, which its claim burns on. */
  paylinkTuple(token: string): QueryEntry<OxideEnvTuple>
  /** The portal the withdrawal executor at `address` serves. */
  executorPortalAt(address: Address): QueryEntry<Address>
  /** The bridge-out `provider`, one per page; null where the profile does not configure it. */
  bridgeOut(provider: BridgeOutProviderId): BridgeOutTracking | null
  /**
   * The `MultiStepExecutor` a burn from `tuple` runs a route on: the pinned deployment's, when
   * that deployment lists `tuple`'s portal; undefined elsewhere.
   */
  multiStepExecutor(tuple: OxideEnvTuple): Promise<MultiStepExecutor | undefined>
  /** The withdrawal tracker's L1 readers; null where the pinned tuple has no withdrawal rails. */
  withdrawalRails(): Service<TrackerRails | null>
  /** The co-signer of `token`'s deployment. */
  teeSignerOfToken(token: string): Promise<RegisteredTeeSigner>
  /** The co-signer of `fleet` for `portal`'s domain: one per fleet and domain. */
  connectFleetSigner(fleet: string, portal: Hex): Service<RegisteredTeeSigner>
  /** `tag`'s Registry resolution; a read once it settles reads again. */
  tagResolution(tag: string): QueryEntry<RegistryTagResolution>
  /** The Aztec major of the retired rollup at `address`; null for the active or an unknown one. */
  retiredRollupMajor(address: string): QueryEntry<string | null>
}

/** What a page-wide read takes: the page's config and its memoized reads. */
export interface PageFacts {
  config: PageReadsConfig
  chain: PageChain
}

/** The fleet a deployment's requests go to: the configured enclave override, else the manifest's router URL. */
export function fleetUrl(
  config: Pick<PageReadsConfig, "enclaveUrl">,
  tuple: Pick<OxideEnvTuple, "enclaveUrl">,
): string {
  return config.enclaveUrl ? `${config.enclaveUrl}/rpc` : tuple.enclaveUrl
}

/** The bridge-out provider `id` names, with its routes and quotes; null where the profile has none. */
export type BridgeOutBuilder = (provider: BridgeOutProviderId) => WebBridgeOut | null

const paylinkSource = () => import("./paylink/paylinkSource")

/** The rollup's slot grid, off the page's node client, so no read of it opens the wallet. */
export const slotGrids = (query: QueryFactory, node: () => Pick<AztecNode, "getL1Constants">) =>
  query<[], ArrivalGrid>("slotGrid", {
    load: () => loadArrivalGrid(node()),
  })()

/** How long the accepted tokens wait before a failed read is read again, doubling to 5 min. */
export const DEPOSIT_TOKENS_RETRY_MS = 5_000

/**
 * What a SIPA of the pinned table accepts for each intent. A failure retries while a screen shows
 * them, and a read after the table's reuse window reads it again, so a changed route shows.
 */
export const depositTokenReads = (
  query: QueryFactory,
  page: PageFacts,
  load = (intent: SipaIntentName) => loadDepositTokens(page, intent),
) =>
  query<[SipaIntentName], DepositTokens>("depositTokens", {
    load,
    stale: DEPLOYMENT_TABLE_TTL_MS,
    retry: { baseMs: DEPOSIT_TOKENS_RETRY_MS, maxMs: 300_000 },
  })

const lower = (address: string) => address.toLowerCase()

/** A bridge chain's public client, one per chain of `config`'s profile; an unlisted chain throws. */
function bridgeChainClients(
  config: Pick<PageReadsConfig, "features">,
  transport: HttpTransportConfig = {},
): (chainId: number) => PublicClient<Transport, Chain> {
  const clients = new Map<number, PublicClient<Transport, Chain>>()
  return (chainId) => {
    let client = clients.get(chainId)
    if (!client) {
      const chain = acrossBridge(config)?.chains.find((c) => c.chainId === chainId)
      if (!chain) throw new WalletError("invariant", `No bridge chain ${chainId} to read`)
      client = createPublicClient({
        chain: bridgeChainFor(chain),
        transport: http(undefined, transport),
      })
      clients.set(chainId, client)
    }
    return client
  }
}

/** An address's activity on one of the bridge's chains; `active` is undefined when no read told. */
export interface ChainActivity {
  chainId: number
  active?: boolean
}

/** Tempo has no native coin: every address reads the same placeholder balance there. */
const NO_NATIVE_BALANCE: readonly number[] = [4217]

/** How long an address's activity on the bridge's chains is kept before it is read again. */
const CHAIN_ACTIVITY_STALE_MS = 5 * 60_000

/**
 * How long one chain's batch of activity reads may take. Under the address check's 5 s wait, so a
 * chain that is slow or rate limited counts as no activity before the check gives up on the L1.
 */
export const CHAIN_ACTIVITY_TIMEOUT_MS = 3_000

type ActivityChain = {
  chainId: number
  in: readonly { address?: string }[]
  out?: readonly { address?: string }[] | undefined
}

/**
 * Whether `address` sent from, or holds the gas coin or a listed token on, `chain`: true once any
 * read finds one, false once every read finds none, else undefined.
 */
export async function chainActivity(
  client: Pick<PublicClient, "getTransactionCount" | "getBalance" | "readContract">,
  chain: ActivityChain,
  address: Address,
): Promise<boolean | undefined> {
  const tokens = new Set(
    [...chain.in, ...(chain.out ?? [])].flatMap((t) => (t.address ? [lower(t.address)] : [])),
  )
  const reads = await Promise.allSettled([
    client.getTransactionCount({ address }).then((nonce) => nonce > 0),
    ...(NO_NATIVE_BALANCE.includes(chain.chainId)
      ? []
      : [client.getBalance({ address }).then((balance) => balance > 0n)]),
    ...[...tokens].map((token) =>
      client
        .readContract({
          address: token as Address,
          abi: erc20Abi,
          functionName: "balanceOf",
          args: [address],
        })
        .then((balance) => balance > 0n),
    ),
  ])
  if (reads.some((r) => r.status === "fulfilled" && r.value)) return true
  return reads.every((r) => r.status === "fulfilled") ? false : undefined
}

/**
 * Each address's activity on every chain of `config`'s bridge, one batch per chain. A chain that
 * refuses, rate limits or passes `timeoutMs` reads as undefined; the read never fails.
 */
export function otherChainActivities(
  query: QueryFactory,
  config: Pick<PageReadsConfig, "features">,
  {
    load,
    timeoutMs = CHAIN_ACTIVITY_TIMEOUT_MS,
  }: {
    load?: ((address: Address) => Promise<readonly ChainActivity[]>) | undefined
    timeoutMs?: number
  } = {},
) {
  const clientOf = bridgeChainClients(config, { batch: true, timeout: timeoutMs, retryCount: 0 })
  return query<[Address], readonly ChainActivity[]>("otherChainActivity", {
    load:
      load ??
      ((address) =>
        Promise.all(
          (acrossBridge(config)?.chains ?? []).map(async (c) => ({
            chainId: c.chainId,
            active: await chainActivity(clientOf(c.chainId), c, address),
          })),
        )),
    stale: CHAIN_ACTIVITY_STALE_MS,
  })
}

/**
 * The page's chain reads over `config` and the engine's chain `core`: its chain reads and the web
 * wallet's own reads beside the core. Each read is kept for the page unless its `stale` says
 * otherwise, and its next read reads a failed one again.
 */
export function createPageChain(
  config: PageReadsConfig,
  { query, now }: { query: QueryFactory; now: () => number },
  core: PageChainCore,
): PageChain & { bridgeOut: BridgeOutBuilder } {
  const client = core.l1Client
  const { oxideTuple: tuple, bridgeOfToken: bridgeOf, tokenImmutablesOf } = core
  const chainReads = createChainReads(
    config,
    {
      query,
      client,
      now,
      bridgeChainClient: bridgeChainClients(config),
      ensClient: () => {
        const chain = l1ChainFor(config.l1ChainId)
        if (!chain.contracts?.ensUniversalResolver) return null
        return createPublicClient({ chain, transport: l1Transport(config) })
      },
      recordedRowToken: async (pinned, intent, token) =>
        recordedRowToken(config, pinned, intent, token),
    },
    core,
  )
  const { bridgeChainClient } = chainReads
  const connect = fleetSignerConnector(config.l1RpcUrl, config.l1Chain)
  const tagResolutions = query<[string], RegistryTagResolution>("tagResolution", {
    load: (tag) => resolveTagViaRegistry({ chain: reads }, tag),
    stale: 0,
  })

  // A failed key retries on the capacity poll's interval, doubling to 5 min, so a failed manifest
  // fetch does not stick until a reload.
  const capacityKeys = query<[string | undefined], PortalCapacityKey>("capacityKey", {
    load: (rowToken) => activeCapacityKey({ chain: reads }, rowToken),
    retry: { baseMs: DEFAULT_PORTAL_CAPACITY_POLICY.refreshMs, maxMs: 300_000 },
  })
  const paylinkTuples = query<[string], OxideEnvTuple>("paylinkTuple", {
    load: async (token) => (await paylinkSource()).paylinkTuple({ config, chain: reads }, token),
  })
  const paylinkExecutors = query<[string], DirectPayout>("paylinkExecutor", {
    load: async (token) => {
      const { paylinkTuple } = await paylinkSource()
      return directPayout(reads, await paylinkTuple({ config, chain: reads }, token))
    },
  })
  const retiredMajors = query<[string], string | null>("retiredRollupMajor", {
    load: async (address) => (await core.nodeGenerations.retiredMajor(address)) ?? null,
  })

  let across: WebBridgeOut | undefined
  const bridgeOut: BridgeOutBuilder = (provider) => {
    if (provider !== "across" || !acrossBridge(config)) return null
    const facts = { config, chain: reads }
    across ??= acrossBridgeOut(facts, {
      tupleOf: async (token) => (await paylinkSource()).paylinkTuple(facts, token),
      client: bridgeChainClient,
    })
    return across
  }

  const reads: PageChain & { bridgeOut: BridgeOutBuilder } = {
    ...core,
    ...chainReads,
    capacityKey: (rowToken) => capacityKeys(rowToken),
    bridgeOut,
    multiStepExecutor: async (tuple) => {
      const { deployment } = await core.oxideDeployment.read()
      const listed = deployment.bridges.some((bridge) =>
        isAddressEqual(bridge.portal as Address, tuple.portal as Address),
      )
      return listed ? deploymentMultiStepExecutor(deployment.features ?? []) : undefined
    },
    withdrawalRails: keyedService(
      "withdrawalRails",
      { retry: "manual" },
      async (_args, _inputs, signal) => trackerRails(client(), await tuple.read(signal), bridgeOut),
    ),
    ...withdrawalReads(client, query),
    activeWithdrawalExecutor: query<[], DirectPayout>("activeWithdrawalExecutor", {
      load: async (signal) => directPayout(reads, await tuple.read(signal)),
    })(),
    paylinkExecutor: paylinkExecutors,
    paylinkTuple: paylinkTuples,
    /** Its deployment's fleet, sealing to the domain of the portal its immutables name. */
    async teeSignerOfToken(token) {
      const [bridge, { portal }] = await Promise.all([
        bridgeOf(token).read(),
        tokenImmutablesOf(token).read(),
      ])
      return reads
        .connectFleetSigner(fleetUrl(config, bridge), portal.toString() as Address)
        .ready()
    },
    /**
     * One signer per fleet and portal domain. A `FleetSigner` re-pins itself when its enclave goes
     * and holds nothing to release, so it has no dispose.
     */
    connectFleetSigner: keyedService(
      "fleetSigner",
      { retry: "manual" },
      ([fleet, portal]: [string, Hex]) => connect(fleet, portal),
    ),
    tagResolution: (tag) => tagResolutions(tag.toLowerCase()),
    retiredRollupMajor: retiredMajors,
  }
  return reads
}

/** What a demo page reads in place of each remote value. */
export interface PageLoaders {
  bridgeOutQuote: (facts: BridgeOutFacts, ask: BridgeOutAsk) => Promise<BridgeOutPriced>
  bridgeOutRoutes: (token: string) => Promise<BridgeOutChain[]>
  bridgeInQuote: (request: BridgeInQuoteRequest) => Promise<BridgeInQuote>
  originBalance: (chainId: number, token: Address, account: Address) => Promise<bigint>
  originToken: (chainId: number, token: Address) => Promise<OriginTokenFacts>
  l1AddressActivity: (address: Address) => Promise<L1AddressActivity>
  otherChainActivity: (address: Address) => Promise<readonly ChainActivity[]>
  etherfiVerdict: (address: Address) => Promise<EtherfiAddressVerdict>
  screening: (address: string, chainId?: number) => Promise<ScreeningVerdict>
  ensAddress: (name: string) => Promise<Address | null>
  /** A swap route's price, and the active executor's terms the direct route prices. */
  swapQuote: {
    simulate: (args: SwapArgs) => Promise<SwapQuote>
    executor: () => Promise<ExecutorTerms>
  }
  /** One quote of the faster withdrawal's reads. */
  fasterOffer: (signal: AbortSignal) => Promise<FasterWithdrawalQuote>
  /** The rollup's slot grid, which the deposit arrival time follows. */
  slotGrid: () => Promise<ArrivalGrid>
  /** ETH's price in USD, at the feed's decimals. */
  ethUsd: () => Promise<bigint>
  /** An investing asset's dollar price, its change over a day and its chart. */
  assetPrices: AssetPriceReads
  /** An investing asset's market figures, by CoinMarketCap id. */
  assetMarket: AssetMarketRead
  /** A pay page's request, resolved to its payee's address. */
  accountlessRequest: (packet: RequestInlinePacket) => Promise<AccountlessResolveResult>
  /** What a donation link's recipient has received through the zk.money portal. */
  donationTotal: (recipient: Address) => Promise<DonationTotal>
  /** A tag's Registry resolution. */
  resolveTag: TagResolver
  /** A split by the seed its link carries (0x-hex). */
  split: (seed: string) => Promise<FoundSplit | null>
  /** A requester's pay-details record by the seed a link carries (0x-hex). */
  payDetails: (seed: string) => Promise<FoundPayDetails | null>
}

/** How often a shown donation total is read again. */
const DONATION_TOTAL_REFRESH_MS = 30_000

/** The page's bridge and L1-address Services and Queries, each built once. */
export type PageReads = ReturnType<typeof createPageReads>

/** How often a shown ETH price is read again; the feed itself updates at most hourly. */
const ETH_USD_REFRESH_MS = 60_000

/**
 * The page's bridge provider and the Queries over it, the bridge-out quotes and routes, and the L1
 * address reads. `dev` puts a demo page's bridge and loaders in place.
 */
export function createPageReads(
  facts: PageFacts,
  query: QueryFactory,
  dev: {
    /** The bridge-out providers the page builds, by id; the queries price asks on them. */
    bridgeOut: BridgeOutBuilder
    bridgeInProvider?: BridgeInProvider
    loaders?: Partial<PageLoaders>
    /** The page clock, in ms. */
    now: () => number
  },
) {
  const { config, chain } = facts
  const loaders = dev.loaders ?? {}
  const donationTallies = new Map<Address, DonationTally>()
  // A token's decimals never change: each is read once per page.
  const tokenDecimals = query<[number, Address], number>("bridgeTokenDecimals", {
    load: (chainId, token) =>
      (chainId === config.l1ChainId
        ? l1PublicClient(config)
        : chain.bridgeChainClient(chainId)
      ).readContract({ address: token, abi: erc20Abi, functionName: "decimals" }),
  })
  const source = bridgeInSource(
    config,
    (chainId, token) => tokenDecimals(chainId, lower(token) as Address).read(),
    dev.bridgeInProvider,
  )
  const bridgeInProvider = fixed("bridgeInProvider", source.provider)
  const bridgeInDeposits = fixed("bridgeInDeposits", source.deposits)
  const prices = assetPrices(
    query,
    loaders.assetPrices ?? defillamaPrices(config.pricesUrl, dev.now),
  )
  const markets = assetMarkets(query, loaders.assetMarket ?? coinmarketcapMarket(config.marketUrl))
  const swapStub = loaders.swapQuote
  const activeExecutorTerms: QueryEntry<ExecutorTerms> = swapStub
    ? query<[], ExecutorTerms>("activeExecutorTerms", { load: () => swapStub.executor() })()
    : chain.activeWithdrawalExecutor
  return {
    /** The profile's bridge-in provider; null where it names none. */
    bridgeInProvider,
    /** The provider's deposits by id; null where it has no such lookup. */
    bridgeInDeposits,
    ...bridgeInQueries(query, {
      client: chain.bridgeChainClient,
      origin: chain.originChain,
      provider: bridgeInProvider,
      loaders,
    }),
    /** The quote of the row `token` settles on for `intent`: its fee and cap, read again on every read. */
    depositQuote: depositQuotes(query, facts),
    ...bridgeOutQueries(query, facts, {
      bridgeOut: dev.bridgeOut,
      quote: loaders.bridgeOutQuote,
      routes: loaders.bridgeOutRoutes,
    }),
    /** Whether a burn from a deployment can pay out ETH. */
    ethPayout: query<[OxideEnvTuple], boolean>("ethPayout", {
      load: async (tuple) => (await ethPayoutRail(chain, tuple)) !== undefined,
    }),
    l1AddressActivity: loaders.l1AddressActivity
      ? query<[Address], L1AddressActivity>("l1AddressActivity", {
          load: loaders.l1AddressActivity,
          stale: 0,
        })
      : chain.l1AddressActivity,
    /** An address's activity on each of the bridge's chains, read on each at once. */
    otherChainActivity: otherChainActivities(query, config, {
      load: loaders.otherChainActivity,
    }),
    etherfiVerdict: loaders.etherfiVerdict
      ? query<[Address], EtherfiAddressVerdict>("etherfiVerdict", {
          load: loaders.etherfiVerdict,
          stale: 0,
        })
      : etherfiVerdicts(query, () => etherfiDeps(config, () => chain.l1Client())),
    /** The swap simulations a withdrawal prices its route with, keyed by its inputs. */
    swapQuote: swapQuotes(query, {
      active: (signal) => chain.oxideTuple.read(signal),
      token: async (token) => (await paylinkSource()).paylinkTuple(facts, token),
      simulate: swapStub
        ? (args) => swapStub.simulate(args)
        : (args, tuple) => simulateSwapForTuple(args, tuple, facts),
    }),
    /** The active executor's fee and beneficiary, which the direct route prices. */
    activeExecutorTerms,
    /** ETH's price in USD from the L1's pinned Chainlink feed, at its decimals; a stale feed fails. */
    ethUsd: query<[], bigint>("ethUsd", {
      load:
        loaders.ethUsd ??
        (() =>
          readEthUsd(l1PublicClient(config), BigInt(config.l1ChainId)).catch((e: unknown) => {
            throw new WalletError("price.unavailable", "ETH/USD feed read failed", { cause: e })
          })),
      poll: ETH_USD_REFRESH_MS,
    })(),
    /**
     * What `recipient` has received through the active deployment's portal since the deployment:
     * every zk.money withdrawal to it, with no sender. Each recipient's tally lives as long as the
     * page, so a poll reads only the blocks settled since the last.
     */
    donationTotal: query<[Address], DonationTotal>("donationTotal", {
      load:
        loaders.donationTotal ??
        (async (recipient, signal) => {
          let tally = donationTallies.get(recipient)
          if (!tally) {
            const tuple = await chain.oxideTuple.read(signal)
            const executor = await chain.multiStepExecutor(tuple)
            const source = donationSource(tuple, executor?.address)
            donationTallies.set(
              recipient,
              (tally = donationTally(l1PublicClient(config), source, recipient)),
            )
          }
          return tally.read()
        }),
      poll: DONATION_TOTAL_REFRESH_MS,
    }),
    /** An investing asset's dollar price, its change over a day and its chart, by DefiLlama coin. */
    assetPrices: prices,
    /** An investing asset's market cap, volume and supply, by CoinMarketCap id. */
    assetMarkets: markets,
    /** The dollar price of each of the deployment's investing assets, each read on its own. */
    spotPrices: spotPrices(query, chain.spotAssets, prices),
    /** A demo page's stand-ins for the remote reads no Query holds; empty on any other page. */
    loaders,
  }
}
