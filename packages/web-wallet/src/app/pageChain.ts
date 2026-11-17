import { WalletError } from "@obsidion/core/errors"
import { createPublicClient, erc20Abi, type Address, type Hex } from "viem"
import type { AztecNode } from "@aztec-labs/aztec.js/node"
import { pinnedHoldings, type DeploymentHoldings, type SipaIntentName } from "@obsidion/core/oxide"
import type { OxideEnvTuple } from "@obsidion/core/types"
import {
  readSipaPortalTerms,
  type BridgeOutProviderId,
  type SipaPortalTerms,
  type WithdrawalExecutor,
  readEthUsd,
} from "@obsidion/sdk"
import {
  createChainFacts,
  DEFAULT_PORTAL_CAPACITY_POLICY,
  DEPLOYMENT_TABLE_TTL_MS,
  ensNames,
  bestEffort,
  deploymentScans,
  fetchSignupResolverRecord,
  fleetSignerConnector,
  HOLDING_PRICE_EVERY_MS,
  holdingPrices,
  keyedService,
  rpcOriginChain,
  savingsHolding,
  savingsHoldings,
  sipaIntentName,
  fixed,
  type BridgeInProvider,
  type BridgeInQuote,
  type BridgeInQuoteRequest,
  type RequestInlinePacket,
  type ScreeningVerdict,
  type Database,
  type PortalCapacityKey,
  type PrimedReads,
  type QueryEntry,
  type QueryFactory,
  type RegistryTagResolution,
  type SipaRecordRoute,
} from "@obsidion/front-core"
import { webBroadcasterArtifact, type WebClassArtifactResolver } from "../config/classArtifacts"
import { l1ChainFor, l1Transport, type WebWalletConfig } from "../config/env"
import { fleetUrl, l1PublicClient, oxideEnvOf, type OxideEnv } from "../config/oxideTuple"
import type { PageChain, PageFacts, SavingsPrice, SavingsPriceRead } from "../session/pageChain"
import {
  bridgeChainClients,
  bridgeInQueries,
  bridgeInSource,
  type OriginTokenFacts,
} from "../features/deposit/bridgeChains"
import {
  acrossBridgeOut,
  bridgeOutQueries,
  type BridgeOutAsk,
  type BridgeOutChain,
  type BridgeOutPriced,
  type WebBridgeOut,
} from "../features/withdraw/bridgeOutQuote"
import { l1AddressActivities, type L1AddressActivity } from "../features/withdraw/addressFacts"
import { etherfiVerdicts, type EtherfiAddressVerdict } from "../features/withdraw/etherfiCheck"
import {
  simulateSwapForTuple,
  type ExecutorTerms,
  type SwapArgs,
  type SwapQuote,
} from "../features/withdraw/withdrawQuote"
import { swapQuotes } from "../features/withdraw/swapQuotes"
import type { FasterWithdrawalQuote } from "../features/withdraw/useFasterWithdrawal"
import type { AccountlessResolveResult } from "../features/requests/accountlessRequest"
import { acrossBridge } from "../session/walletChains"
import type { ArrivalGrid } from "../features/deposit/depositArrival"
import type { DepositTokens } from "../features/sipa/loadDepositFacts"
import { resolveTagViaRegistry } from "../features/contacts/registryResolution"
import { trackerRails, withdrawalReads } from "../features/withdraw/executorReads"
import { activeCapacityKey } from "../features/deposit/capacityStore"
import { CHAIN_READS_PREFIX } from "../platform/storage/storageKeys"

/** The bridge-out provider `id` names, with its routes and quotes; null where the profile has none. */
export type BridgeOutBuilder = (provider: BridgeOutProviderId) => WebBridgeOut | null

const depositFacts = () => import("../features/sipa/loadDepositFacts")
const paylinkSource = () => import("../features/paylink/paylinkSource")
const withdrawalFee = () => import("../features/withdraw/withdrawalFee")
const sourceGeneration = () => import("../platform/sourceGeneration")
const depositArrival = () => import("../features/deposit/depositArrival")

/** The rollup's slot grid, off the page's node client, so no read of it opens the wallet. */
export const slotGrids = (query: QueryFactory, node: () => Pick<AztecNode, "getL1Constants">) =>
  query<[], ArrivalGrid>("slotGrid", {
    load: async () => (await depositArrival()).loadArrivalGrid(node()),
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
  load = async (intent: SipaIntentName) => (await depositFacts()).loadDepositTokens(page, intent),
) =>
  query<[SipaIntentName], DepositTokens>("depositTokens", {
    load,
    stale: DEPLOYMENT_TABLE_TTL_MS,
    retry: { baseMs: DEPOSIT_TOKENS_RETRY_MS, maxMs: 300_000 },
  })

const lower = (address: string) => address.toLowerCase()

/** How long a failed SIPA terms read waits before it reads again, while a deposit's reason is shown. */
const TERMS_RETRY_MS = 15_000

/** How long a resolver-operator selection is reused. Selecting one scans the deployment's whole
 *  operator log history, and the tag step starts it ahead of the claim. */
export const RESOLVER_OPERATOR_REUSE_MS = 5 * 60_000

/**
 * The page's chain reads over `config`, the profile's class catalog `resolve`, and `primed`: its
 * {@link createChainFacts} facts and the web wallet's own reads. Each read is kept for the page
 * unless its `stale` says otherwise, and its next read reads a failed one again.
 */
export function createPageChain(
  config: WebWalletConfig,
  { query, database, now }: { query: QueryFactory; database: Database; now: () => number },
  resolve?: WebClassArtifactResolver,
  primed?: PrimedReads,
): PageChain & { bridgeOut: BridgeOutBuilder } {
  const { network } = config
  const client = () => l1PublicClient(config)
  const bridgeChainClient = bridgeChainClients(config)
  const scans = deploymentScans(query, client, database.scoped(CHAIN_READS_PREFIX))
  const chainFacts = createChainFacts(config, { query, client }, primed)
  const {
    oxideDeployment: deployment,
    oxideTuple: tuple,
    bridgeOfToken: bridgeOf,
    tokenImmutablesOf,
  } = chainFacts
  const holdings = query<[], DeploymentHoldings>("holdings", {
    load: async (signal) => pinnedHoldings(await deployment.read(signal), config.portals?.savings),
  })()
  const holdingPrice = holdingPrices(query, client, now)
  const savingsPrices = query<[], readonly SavingsPriceRead[]>("savingsPrices", {
    load: async (signal) => {
      const priced = savingsHoldings(await holdings.read(signal), config.holdings)
      return Promise.all(
        priced.map(async (holding): Promise<SavingsPriceRead> => {
          const entry = holdingPrice(holding)
          const read = await bestEffort("unknown", entry.read(signal))
          signal.throwIfAborted()
          const kept = entry.get()
          const price = read ?? (kept.status === "ready" ? kept.value : undefined)
          return price ? { ...price, holding } : { holding, failed: true }
        }),
      )
    },
    poll: HOLDING_PRICE_EVERY_MS,
  })()
  const connect = fleetSignerConnector(config.l1RpcUrl, config.l1Chain)
  const portalTerms = query<[SipaRecordRoute, string | undefined], SipaPortalTerms>(
    "sipaPortalTerms",
    {
      load: async (route, token, signal) => {
        const [{ recordedRowToken }, pinned] = await Promise.all([
          depositFacts(),
          deployment.read(signal),
        ])
        return readSipaPortalTerms(client(), {
          ...route,
          token: recordedRowToken(config, pinned, sipaIntentName(route.intent), token),
        })
      },
      retry: { baseMs: TERMS_RETRY_MS, maxMs: TERMS_RETRY_MS },
    },
  )
  const tagResolutions = query<[string], RegistryTagResolution>("tagResolution", {
    load: (tag) => resolveTagViaRegistry({ config, chain: reads }, tag),
    stale: 0,
  })

  // A failed key retries on the capacity poll's interval, doubling to 5 min, so a failed manifest
  // fetch does not stick until a reload.
  const capacityKeys = query<[string | undefined], PortalCapacityKey>("capacityKey", {
    load: (rowToken) => activeCapacityKey({ config, chain: reads }, rowToken),
    retry: { baseMs: DEFAULT_PORTAL_CAPACITY_POLICY.refreshMs, maxMs: 300_000 },
  })
  const paylinkTuples = query<[string], OxideEnvTuple>("paylinkTuple", {
    load: async (token) => (await paylinkSource()).paylinkTuple({ config, chain: reads }, token),
  })
  const paylinkExecutors = query<[string], WithdrawalExecutor>("paylinkExecutor", {
    load: async (token) => {
      const [{ paylinkTuple }, { withdrawalExecutor }] = await Promise.all([
        paylinkSource(),
        withdrawalFee(),
      ])
      return withdrawalExecutor(
        reads,
        await paylinkTuple({ config, chain: reads }, token),
        "stablecoin",
      )
    },
  })
  const retiredMajors = query<[string], string | null>("retiredRollupMajor", {
    load: async (address) =>
      (await (await sourceGeneration()).retiredRollupMajor(config, address)) ?? null,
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
    ...chainFacts,
    /** Kept for {@link RESOLVER_OPERATOR_REUSE_MS}: the resolver operator is reused that long. */
    oxideEnv: query<[], OxideEnv>("oxideEnv", {
      load: async (signal) => {
        const pinned = await tuple.read(signal)
        const publicClient = client()
        const record = await fetchSignupResolverRecord(scans, pinned, network)
        return oxideEnvOf(config, pinned, publicClient, record)
      },
      stale: RESOLVER_OPERATOR_REUSE_MS,
    })(),
    sipaPortalTerms: (route, token) =>
      portalTerms({ forwardingTable: route.forwardingTable, intent: route.intent }, token),
    capacityKey: (rowToken) => capacityKeys(rowToken),
    bridgeChainClient,
    originChain: rpcOriginChain(bridgeChainClient),
    bridgeOut,
    withdrawalRails: keyedService(
      "withdrawalRails",
      { retry: "manual" },
      async (_args, _inputs, signal) => trackerRails(client(), await tuple.read(signal), bridgeOut),
    ),
    ...withdrawalReads(client, query),
    activeWithdrawalExecutor: query<[], WithdrawalExecutor>("activeWithdrawalExecutor", {
      load: async (signal) => {
        const { withdrawalExecutor } = await withdrawalFee()
        return withdrawalExecutor(reads, await tuple.read(signal), "stablecoin")
      },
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
    holdings,
    holdingPrice,
    savingsPrices,
    savingsPrice: query<[], SavingsPrice | null>("savingsPrice", {
      load: async (signal) => {
        const holding = savingsHolding(await holdings.read(signal), config.holdings)
        return holding ? { ...(await holdingPrice(holding).read(signal)), holding } : null
      },
      poll: HOLDING_PRICE_EVERY_MS,
    })(),
    tagResolution: (tag) => tagResolutions(tag.toLowerCase()),
    retiredRollupMajor: retiredMajors,
    broadcasterArtifact: webBroadcasterArtifact(resolve),
    ensClient: () => {
      const chain = l1ChainFor(config.l1ChainId)
      if (!chain.contracts?.ensUniversalResolver) return null
      return createPublicClient({ chain, transport: l1Transport(config) })
    },
    ensName: ensNames(query, () => reads.ensClient()),
    scans,
  }
  return reads
}

/** What a demo page reads in place of each remote value. */
export interface PageLoaders {
  bridgeOutQuote: (facts: PageFacts, ask: BridgeOutAsk) => Promise<BridgeOutPriced>
  bridgeOutRoutes: (token: string) => Promise<BridgeOutChain[]>
  bridgeInQuote: (request: BridgeInQuoteRequest) => Promise<BridgeInQuote>
  originBalance: (chainId: number, token: Address, account: Address) => Promise<bigint>
  originToken: (chainId: number, token: Address) => Promise<OriginTokenFacts>
  l1AddressActivity: (address: Address) => Promise<L1AddressActivity>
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
  /** A pay page's request, resolved to its payee's address. */
  accountlessRequest: (packet: RequestInlinePacket) => Promise<AccountlessResolveResult>
}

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
  },
) {
  const { config, chain } = facts
  const loaders = dev.loaders ?? {}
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
    /** The deposit fee of the row for `token`, decimal in its token, read again on every read. */
    rowDepositFee: query<[Address], string>("rowDepositFee", {
      load: async (token) =>
        (await (await depositFacts()).loadDepositDisplayFacts(facts, { settlesIn: token })).fee,
      stale: 0,
    }),
    ...bridgeOutQueries(query, facts, {
      bridgeOut: dev.bridgeOut,
      quote: loaders.bridgeOutQuote,
      routes: loaders.bridgeOutRoutes,
    }),
    l1AddressActivity: loaders.l1AddressActivity
      ? query<[Address], L1AddressActivity>("l1AddressActivity", {
          load: loaders.l1AddressActivity,
          stale: 0,
        })
      : l1AddressActivities(query, () => l1PublicClient(config)),
    etherfiVerdict: loaders.etherfiVerdict
      ? query<[Address], EtherfiAddressVerdict>("etherfiVerdict", {
          load: loaders.etherfiVerdict,
          stale: 0,
        })
      : etherfiVerdicts(query, config),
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
    /** A demo page's stand-ins for the remote reads no Query holds; empty on any other page. */
    loaders,
  }
}
