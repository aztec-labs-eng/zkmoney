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
  withdrawalExecutor,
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

export interface AcrossProfile extends BridgeProfile, BridgeOutProfile {
  chains: readonly (BridgeChain & BridgeOutChainProfile & AcrossChainProfile)[]
}

export type PageReadsConfig = Pick<
  PageChainConfig,
  "network" | "oxideProfile" | "ethereumMainnetRpcUrl" | "optimismRpcUrl"
> &
  ChainReadsConfig &
  DepositTokensConfig & {
    enclaveUrl: string
    sourceRollupNodes?: ReadonlyMap<string, string>
    features: { across?: AcrossProfile }
    pricesUrl: string
    marketUrl: string
  }

export interface PageChain extends PageChainCore, ChainReads {
  capacityKey(rowToken?: string): QueryEntry<PortalCapacityKey>
  withdrawalExecutorAt(
    address: Address,
    kind?: WithdrawalExecutorKind,
  ): QueryEntry<WithdrawalExecutor>
  activeWithdrawalExecutor: QueryEntry<WithdrawalExecutor>
  paylinkExecutor(token: string): QueryEntry<WithdrawalExecutor>
  paylinkTuple(token: string): QueryEntry<OxideEnvTuple>
  executorPortalAt(address: Address): QueryEntry<Address>
  executorSubsidyAt(address: Address): QueryEntry<Address>
  bridgeOut(provider: BridgeOutProviderId): BridgeOutTracking | null
  multiStepExecutor(tuple: OxideEnvTuple): Promise<MultiStepExecutor | undefined>
  withdrawalRails(): Service<TrackerRails | null>
  teeSignerOfToken(token: string): Promise<RegisteredTeeSigner>
  connectFleetSigner(fleet: string, portal: Hex): Service<RegisteredTeeSigner>
  tagResolution(tag: string): QueryEntry<RegistryTagResolution>
  retiredRollupMajor(address: string): QueryEntry<string | null>
}

export interface PageFacts {
  config: PageReadsConfig
  chain: PageChain
}

export function fleetUrl(
  config: Pick<PageReadsConfig, "enclaveUrl">,
  tuple: Pick<OxideEnvTuple, "enclaveUrl">,
): string {
  return config.enclaveUrl ? `${config.enclaveUrl}/rpc` : tuple.enclaveUrl
}

export type BridgeOutBuilder = (provider: BridgeOutProviderId) => WebBridgeOut | null

const paylinkSource = () => import("./paylink/paylinkSource")

export const slotGrids = (query: QueryFactory, node: () => Pick<AztecNode, "getL1Constants">) =>
  query<[], ArrivalGrid>("slotGrid", {
    load: () => loadArrivalGrid(node()),
  })()

export const DEPOSIT_TOKENS_RETRY_MS = 5_000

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

function bridgeChainClients(
  config: Pick<PageReadsConfig, "features">,
): (chainId: number) => PublicClient<Transport, Chain> {
  const clients = new Map<number, PublicClient<Transport, Chain>>()
  return (chainId) => {
    let client = clients.get(chainId)
    if (!client) {
      const chain = acrossBridge(config)?.chains.find((c) => c.chainId === chainId)
      if (!chain) throw new WalletError("invariant", `No bridge chain ${chainId} to read`)
      client = createPublicClient({ chain: bridgeChainFor(chain), transport: http() })
      clients.set(chainId, client)
    }
    return client
  }
}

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

  const capacityKeys = query<[string | undefined], PortalCapacityKey>("capacityKey", {
    load: (rowToken) => activeCapacityKey({ chain: reads }, rowToken),
    retry: { baseMs: DEFAULT_PORTAL_CAPACITY_POLICY.refreshMs, maxMs: 300_000 },
  })
  const paylinkTuples = query<[string], OxideEnvTuple>("paylinkTuple", {
    load: async (token) => (await paylinkSource()).paylinkTuple({ config, chain: reads }, token),
  })
  const paylinkExecutors = query<[string], WithdrawalExecutor>("paylinkExecutor", {
    load: async (token) => {
      const { paylinkTuple } = await paylinkSource()
      return withdrawalExecutor(
        reads,
        await paylinkTuple({ config, chain: reads }, token),
        "stablecoin",
      )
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
    activeWithdrawalExecutor: query<[], WithdrawalExecutor>("activeWithdrawalExecutor", {
      load: async (signal) => withdrawalExecutor(reads, await tuple.read(signal), "stablecoin"),
    })(),
    paylinkExecutor: paylinkExecutors,
    paylinkTuple: paylinkTuples,
    async teeSignerOfToken(token) {
      const [bridge, { portal }] = await Promise.all([
        bridgeOf(token).read(),
        tokenImmutablesOf(token).read(),
      ])
      return reads
        .connectFleetSigner(fleetUrl(config, bridge), portal.toString() as Address)
        .ready()
    },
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

export interface PageLoaders {
  bridgeOutQuote: (facts: BridgeOutFacts, ask: BridgeOutAsk) => Promise<BridgeOutPriced>
  bridgeOutRoutes: (token: string) => Promise<BridgeOutChain[]>
  bridgeInQuote: (request: BridgeInQuoteRequest) => Promise<BridgeInQuote>
  originBalance: (chainId: number, token: Address, account: Address) => Promise<bigint>
  originToken: (chainId: number, token: Address) => Promise<OriginTokenFacts>
  l1AddressActivity: (address: Address) => Promise<L1AddressActivity>
  etherfiVerdict: (address: Address) => Promise<EtherfiAddressVerdict>
  screening: (address: string, chainId?: number) => Promise<ScreeningVerdict>
  ensAddress: (name: string) => Promise<Address | null>
  swapQuote: {
    simulate: (args: SwapArgs) => Promise<SwapQuote>
    executor: () => Promise<ExecutorTerms>
  }
  fasterOffer: (signal: AbortSignal) => Promise<FasterWithdrawalQuote>
  slotGrid: () => Promise<ArrivalGrid>
  ethUsd: () => Promise<bigint>
  assetPrices: AssetPriceReads
  assetMarket: AssetMarketRead
  accountlessRequest: (packet: RequestInlinePacket) => Promise<AccountlessResolveResult>
  donationTotal: (recipient: Address) => Promise<DonationTotal>
  resolveTag: TagResolver
  split: (seed: string) => Promise<FoundSplit | null>
  payDetails: (seed: string) => Promise<FoundPayDetails | null>
}

const DONATION_TOTAL_REFRESH_MS = 30_000

export type PageReads = ReturnType<typeof createPageReads>

const ETH_USD_REFRESH_MS = 60_000

export function createPageReads(
  facts: PageFacts,
  query: QueryFactory,
  dev: {
    bridgeOut: BridgeOutBuilder
    bridgeInProvider?: BridgeInProvider
    loaders?: Partial<PageLoaders>
    now: () => number
  },
) {
  const { config, chain } = facts
  const loaders = dev.loaders ?? {}
  const donationTallies = new Map<Address, DonationTally>()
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
    bridgeInProvider,
    bridgeInDeposits,
    ...bridgeInQueries(query, {
      client: chain.bridgeChainClient,
      origin: chain.originChain,
      provider: bridgeInProvider,
      loaders,
    }),
    depositQuote: depositQuotes(query, facts),
    ...bridgeOutQueries(query, facts, {
      bridgeOut: dev.bridgeOut,
      quote: loaders.bridgeOutQuote,
      routes: loaders.bridgeOutRoutes,
    }),
    ethPayout: query<[OxideEnvTuple], boolean>("ethPayout", {
      load: async (tuple) => (await ethPayoutRail(chain, tuple)) !== undefined,
    }),
    l1AddressActivity: loaders.l1AddressActivity
      ? query<[Address], L1AddressActivity>("l1AddressActivity", {
          load: loaders.l1AddressActivity,
          stale: 0,
        })
      : chain.l1AddressActivity,
    etherfiVerdict: loaders.etherfiVerdict
      ? query<[Address], EtherfiAddressVerdict>("etherfiVerdict", {
          load: loaders.etherfiVerdict,
          stale: 0,
        })
      : etherfiVerdicts(query, () => etherfiDeps(config, () => chain.l1Client())),
    swapQuote: swapQuotes(query, {
      active: (signal) => chain.oxideTuple.read(signal),
      token: async (token) => (await paylinkSource()).paylinkTuple(facts, token),
      simulate: swapStub
        ? (args) => swapStub.simulate(args)
        : (args, tuple) => simulateSwapForTuple(args, tuple, facts),
    }),
    activeExecutorTerms,
    ethUsd: query<[], bigint>("ethUsd", {
      load:
        loaders.ethUsd ??
        (() =>
          readEthUsd(l1PublicClient(config), BigInt(config.l1ChainId)).catch((e: unknown) => {
            throw new WalletError("price.unavailable", "ETH/USD feed read failed", { cause: e })
          })),
      poll: ETH_USD_REFRESH_MS,
    })(),
    donationTotal: query<[Address], DonationTotal>("donationTotal", {
      load:
        loaders.donationTotal ??
        (async (recipient, signal) => {
          const source = donationSource(await chain.oxideTuple.read(signal))
          let tally = donationTallies.get(recipient)
          if (!tally)
            donationTallies.set(
              recipient,
              (tally = donationTally(l1PublicClient(config), source, recipient)),
            )
          return tally.read()
        }),
      poll: DONATION_TOTAL_REFRESH_MS,
    }),
    assetPrices: prices,
    assetMarkets: markets,
    spotPrices: spotPrices(query, chain.spotAssets, prices),
    loaders,
  }
}
