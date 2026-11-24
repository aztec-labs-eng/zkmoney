import { acrossEscrowFactory, acrossExit } from "@obsidion/config-client"
import { WalletError } from "@obsidion/core/errors"
import {
  createPublicClient,
  erc20Abi,
  getAddress,
  hexToBytes,
  http,
  isAddress,
  type Address,
  type Chain,
  type Hex,
  type PublicClient,
  type Transport,
} from "viem"
import type { AztecNode } from "@aztec-labs/aztec.js/node"
import type { SipaIntentName } from "@obsidion/core/oxide"
import type { OxideEnvTuple } from "@obsidion/core/types"
import {
  type BridgeOutProviderId,
  type WithdrawalExecutor,
  donationTotal,
  type DonationLink,
  readEthUsd,
  resolveShortDonation,
} from "@obsidion/sdk"
import {
  createChainReads,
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
  loadDepositDisplayFacts,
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
} from "@obsidion/front-core"
import { l1ChainFor, l1Transport, type WebWalletConfig } from "../config/env"
import { fleetUrl, l1PublicClient } from "../config/oxideTuple"
import type { PageChain, PageFacts } from "../session/pageChain"
import {
  bridgeInQueries,
  bridgeInSource,
  type OriginTokenFacts,
} from "@obsidion/wallet-features/flows/deposit/bridgeChains"
import {
  acrossBridgeOut,
  bridgeOutQueries,
  type BridgeOutAsk,
  type BridgeOutChain,
  type BridgeOutFacts,
  type BridgeOutPriced,
  type WebBridgeOut,
} from "@obsidion/wallet-features/flows/withdraw/bridgeOutQuote"
import { etherfiDeps } from "@obsidion/front-core"
import type { AccountlessResolveResult } from "@obsidion/wallet-features/flows/requests/accountlessRequest"
import { acrossBridge, bridgeChainFor } from "../session/walletChains"
import { resolveTagViaRegistry } from "@obsidion/wallet-features/flows/contacts/registryResolution"

/** The bridge-out provider `id` names, with its routes and quotes; null where the profile has none. */
export type BridgeOutBuilder = (provider: BridgeOutProviderId) => WebBridgeOut | null

const paylinkSource = () => import("@obsidion/wallet-features/flows/paylink/paylinkSource")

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
  config: Pick<WebWalletConfig, "features">,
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

/**
 * The page's chain reads over `config` and the engine's chain `core`: its chain reads and the web
 * wallet's own reads beside the core. Each read is kept for the page unless its `stale` says
 * otherwise, and its next read reads a failed one again.
 */
export function createPageChain(
  config: WebWalletConfig,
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
    acrossEscrowFactory: async (tuple) => {
      const across = acrossBridge(config)
      if (!across?.oxide.exit) return undefined
      const { deployment } = await core.oxideDeployment.read()
      return acrossEscrowFactory(acrossExit(across, deployment), tuple)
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
  /** What a donation link's recipient has received through the zk.money portal. */
  donationTotal: (recipient: Address) => Promise<DonationTotal>
  /** The donation a short link's seed stands for. */
  donationLink: (seed: Uint8Array) => Promise<DonationLink | undefined>
  /** A tag's Registry resolution. */
  resolveTag: TagResolver
}

/** A donation link's total raised, in the withdrawal token's atomic units, and its count. */
export interface DonationTotal {
  total: bigint
  count: number
}

/** How often a shown donation total is read again. */
const DONATION_TOTAL_REFRESH_MS = 30_000

/** How often a donation link whose announce tx hasn't landed is looked up again. */
const DONATION_LINK_RETRY_MS = 5_000

/**
 * What a donation total reads on the deployment: the token its executors pay out in, those
 * executors, the portal whose withdrawals count, and the first block that can hold one.
 */
function donationSource(tuple: OxideEnvTuple) {
  const payers = [tuple.stablecoinWithdrawalExecutor, tuple.plainWithdrawalExecutor].filter(
    (payer): payer is Address => payer !== undefined && isAddress(payer),
  )
  return {
    token: getAddress(tuple.token),
    payers,
    portal: getAddress(tuple.portal),
    ...(tuple.deployedAtBlock ? { fromBlock: BigInt(tuple.deployedAtBlock) } : {}),
  }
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
    /** The page's own node client, for the reads a visitor's page makes. */
    node: () => Pick<AztecNode, "getPrivateLogsByTags">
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
      load: async (token) => (await loadDepositDisplayFacts(facts, { settlesIn: token })).fee,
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
      : chain.l1AddressActivity,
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
     * every zk.money withdrawal to it, with no sender.
     */
    donationTotal: query<[Address], DonationTotal>("donationTotal", {
      load:
        loaders.donationTotal ??
        (async (recipient, signal) => {
          const tuple = await chain.oxideTuple.read(signal)
          return donationTotal(l1PublicClient(config), { ...donationSource(tuple), recipient })
        }),
      poll: DONATION_TOTAL_REFRESH_MS,
    }),
    /**
     * The donation a short link's seed (hex) stands for; undefined until its announce tx lands, so
     * it is looked up again until then. A visitor has no contract service: the SDK reads its
     * bundled locator class.
     */
    donationLink: query<[seedHex: Hex], DonationLink | undefined>("donationLink", {
      load: (seedHex) => {
        const seed = hexToBytes(seedHex)
        return loaders.donationLink
          ? loaders.donationLink(seed)
          : resolveShortDonation({ node: dev.node() }, seed)
      },
      poll: DONATION_LINK_RETRY_MS,
      final: (link) => link !== undefined,
    }),
    /** A demo page's stand-ins for the remote reads no Query holds; empty on any other page. */
    loaders,
  }
}
