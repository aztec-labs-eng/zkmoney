import { createPublicClient, erc20Abi, type Address, type Hex } from "viem"
import type { OxideEnvTuple } from "@obsidion/core/types"
import type { AztecNode } from "@aztec-labs/aztec.js/node"
import {
  bridgeOfTuple,
  deploymentHoldings,
  feeTokenBridge,
  isRetiredRollupSource,
  loadOxideDeployment,
  loadRetiredRollupSources,
  type DeploymentHoldings,
  type OxideDeployment,
  type OxideDeploymentTable,
  type PinnedOxideDeployment,
  type SipaIntentName,
} from "@obsidion/core/oxide"
import {
  readDeploymentTable,
  readSipaPortalTerms,
  type OxideTokenImmutables,
  type PortalDomain,
  type SipaPortalTerms,
  type WithdrawalExecutor,
} from "@obsidion/sdk"
import {
  DEFAULT_PORTAL_CAPACITY_POLICY,
  ensNames,
  deploymentScans,
  fetchSignupResolverRecord,
  fleetSignerConnector,
  HOLDING_PRICE_EVERY_MS,
  holdingPrices,
  keyedService,
  loadOxideManifestTuple,
  savingsHoldings,
  sipaIntentName,
  type Database,
  type PortalCapacityKey,
  type QueryFactory,
  type RegistryTagResolution,
  type SipaRecordRoute,
} from "@obsidion/front-core"
import { webBroadcasterArtifact, type WebClassArtifactResolver } from "../config/classArtifacts"
import { l1ChainFor, l1Transport, type WebWalletConfig } from "../config/env"
import {
  ASSET_TUPLE_TIMEOUT_MS,
  fleetUrl,
  l1PublicClient,
  loadManifestBridges,
  loadManifestDeployments,
  oxideEnvOf,
  type OxideEnv,
  requireTupleField,
  withRegistryController,
} from "../config/oxideTuple"
import {
  bridgeOfToken,
  portalContract,
  readTokenImmutables,
  readWithRetry,
} from "../features/token/oxideToken"
import type { PageChain, PageFacts, SavingsPrice } from "../session/pageChain"
import type { ArrivalGrid } from "../features/deposit/depositArrival"
import type { DepositTokens } from "../features/sipa/loadDepositFacts"
import { resolveTagViaRegistry } from "../features/contacts/registryResolution"
import { trackerRails, withdrawalReads } from "../features/withdraw/executorReads"
import { activeCapacityKey } from "../features/deposit/capacityStore"
import { withTimeout } from "../lib/withTimeout"
import { CHAIN_READS_PREFIX } from "../platform/storage/storageKeys"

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

/** What a page's reads start from in place of the manifest: the demo's fixtures. */
export interface PrimedReads {
  tuple: OxideEnvTuple
  deployment?: PinnedOxideDeployment
}

const lower = (address: string) => address.toLowerCase()

/** How long a read of the table's rows is reused. The owner can change a row at any time. */
export const DEPLOYMENT_TABLE_TTL_MS = 30_000

/** How long a failed SIPA terms read waits before it reads again, while a deposit's reason is shown. */
const TERMS_RETRY_MS = 15_000

/** How long a resolver-operator selection is reused. Selecting one scans the deployment's whole
 *  operator log history, and the tag step starts it ahead of the claim. */
export const RESOLVER_OPERATOR_REUSE_MS = 5 * 60_000

/**
 * The page's chain reads over `config`, the profile's class catalog `resolve`, and `primed`. Each
 * read is kept for the page unless its `stale` says otherwise, and its next read reads a failed one
 * again. The tuple and the table come off one manifest fetch, so they always come from one republish.
 */
export function createPageChain(
  config: WebWalletConfig,
  { query, database, now }: { query: QueryFactory; database: Database; now: () => number },
  resolve?: WebClassArtifactResolver,
  primed?: PrimedReads,
): PageChain {
  const { network } = config
  const client = () => l1PublicClient(config)
  const scans = deploymentScans(query, client, database.scoped(CHAIN_READS_PREFIX))
  // After an invalidation each fetch revalidates with the host, so a host `max-age` cannot delay
  // a feature.
  let revalidate = false
  const deployment = query<[], PinnedOxideDeployment>("oxideDeployment", {
    load: async () =>
      !revalidate && primed?.deployment
        ? primed.deployment
        : loadOxideDeployment({
            ...config.oxideProfile,
            network,
            ...(revalidate ? { cache: "no-cache" as const } : {}),
          }),
  })()
  const holdings = query<[], DeploymentHoldings>("holdings", {
    load: async (signal) => deploymentHoldings((await deployment.read(signal)).deployment),
  })()
  const holdingPrice = holdingPrices(query, client, now)
  const savingsPrices = query<[], readonly SavingsPrice[]>("savingsPrices", {
    load: async (signal) => {
      const sky = savingsHoldings(await holdings.read(signal), config.holdings)
      return Promise.all(
        sky.map(async (holding) => ({ ...(await holdingPrice(holding).read(signal)), holding })),
      )
    },
    poll: HOLDING_PRICE_EVERY_MS,
    stale: HOLDING_PRICE_EVERY_MS,
  })()
  const tuple = query<[], OxideEnvTuple>("oxideTuple", {
    load: async (signal) =>
      primed
        ? primed.tuple
        : withRegistryController(config, (await deployment.read(signal)).pinned.tuple),
  })()
  const table = query<[], OxideDeploymentTable>("deploymentTable", {
    load: async (signal) =>
      readDeploymentTable(client(), (await deployment.read(signal)).deployment),
    stale: DEPLOYMENT_TABLE_TTL_MS,
  })()
  const otherManifestSources = query<[], OxideEnvTuple[]>("otherManifestSources", {
    load: () => {
      const pins = (config.sourceRollups ?? []).flatMap((rollup) =>
        rollup.manifestUrl === config.oxideProfile.manifestUrl
          ? []
          : rollup.pins.map((pin) => ({ ...pin, manifestUrl: rollup.manifestUrl })),
      )
      return withTimeout(
        Promise.all(pins.map((pin) => loadOxideManifestTuple({ ...pin, network }))),
        ASSET_TUPLE_TIMEOUT_MS,
      )
    },
  })()
  // A list missing another manifest's bridges is read again on its next read.
  const partial = new WeakSet<OxideEnvTuple[]>()
  const bridges = query<[], OxideEnvTuple[]>("manifestBridges", {
    load: async (signal) => {
      let listedAll = true
      const [listed, others] = await withTimeout(
        Promise.all([
          loadManifestBridges(config.oxideProfile.manifestUrl),
          otherManifestSources.read(signal).catch(() => {
            listedAll = false
            return []
          }),
        ]),
        ASSET_TUPLE_TIMEOUT_MS,
      )
      const list = [...listed, ...others]
      if (!listedAll) partial.add(list)
      return list
    },
    stale: (list) => partial.has(list),
  })()
  const txAmountCap = query<[Address], bigint>("txAmountCap", {
    load: (portal) => readWithRetry(() => portalContract(client(), portal).getTxAmountCap()),
  })
  const tokenImmutables = query<[Address], OxideTokenImmutables>("tokenImmutables", {
    load: (portal) => readTokenImmutables(reads, client, portal),
  })
  const bridgeOf = query<[string], OxideEnvTuple>("bridgeOfToken", {
    load: (token) => bridgeOfToken(reads, token),
    stale: 0,
  })
  const tokenImmutablesOf = query<[string], OxideTokenImmutables>("tokenImmutablesOf", {
    load: async (token, signal) => {
      const { portal } = await bridgeOf(token).read(signal)
      return tokenImmutables(portal as Address).read(signal)
    },
    stale: 0,
  })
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
  const sipaDeploymentTable = query<[string], OxideDeploymentTable>("sipaDeploymentTable", {
    load: async (forwardingTable, signal) => {
      const { deployment: current } = await deployment.read(signal)
      if (current.forwardingTable?.toLowerCase() === lower(forwardingTable)) {
        return table.read(signal)
      }
      const pinnedPortals = new Set(current.bridges.map(({ portal }) => lower(portal)))
      const others = (await bridges.read(signal))
        .filter(({ portal }) => !pinnedPortals.has(lower(portal)))
        .map(bridgeOfTuple)
      return readDeploymentTable(client(), {
        ...current,
        forwardingTable,
        bridges: [...current.bridges, ...others],
      })
    },
    stale: 0,
  })

  const portalTuples = query<[string, string | undefined], OxideEnvTuple>("portalTuple", {
    load: (portal, expectedGitSha) =>
      withTimeout(
        loadOxideManifestTuple({
          manifestUrl: config.oxideProfile.manifestUrl,
          portal,
          ...(expectedGitSha ? { expectedGitSha } : {}),
          network,
        }),
        ASSET_TUPLE_TIMEOUT_MS,
      ),
  })

  // A failed key retries on the capacity poll's interval, doubling to 5 min, so a failed manifest
  // fetch does not stick until a reload.
  const capacityKeys = query<[string | undefined], PortalCapacityKey>("capacityKey", {
    load: (rowToken) => activeCapacityKey({ config, chain: reads }, rowToken),
    retry: { baseMs: DEFAULT_PORTAL_CAPACITY_POLICY.refreshMs, maxMs: 300_000 },
  })
  const paylinkExecutors = query<[string], WithdrawalExecutor>("paylinkExecutor", {
    load: async (token) => {
      const [{ paylinkTuple }, { withdrawalExecutor }] = await Promise.all([
        paylinkSource(),
        withdrawalFee(),
      ])
      return withdrawalExecutor(reads, await paylinkTuple({ config, chain: reads }, token))
    },
  })
  const retiredMajors = query<[string], string | null>("retiredRollupMajor", {
    load: async (address) =>
      (await (await sourceGeneration()).retiredRollupMajor(config, address)) ?? null,
  })

  const reads: PageChain = {
    oxideTuple: tuple,
    oxideDeployment: deployment,
    /**
     * Fetches the manifest again, so a feature it gained, such as a migration executor, is read in
     * place. The tuple stays: the pinned bridge does not change when a feature is added, and a
     * repoint to another portal goes through the Reload prompt.
     */
    invalidateDeployment: () => {
      revalidate = true
      deployment.refresh()
    },
    /** The fee token's bridge, or the pinned one's own entry, which carries its overlay. */
    feeTokenBridgeTuple: query<[], OxideEnvTuple>("feeTokenBridgeTuple", {
      load: async (signal) => {
        const [pinned, { deployment: current }] = await Promise.all([
          tuple.read(signal),
          deployment.read(signal),
        ])
        const fee = feeTokenBridge(current)
        return !fee || lower(fee.portal) === lower(pinned.portal) ? pinned : fee.tuple
      },
      stale: 0,
    })(),
    deploymentTable: table,
    /**
     * The pinned table's rows, or after a repoint those of the earlier table an address committed
     * to. That table may route a token to a bridge the pinned deployment has since replaced or
     * dropped, so every bridge the manifests list is a candidate.
     */
    sipaDeploymentTable,
    /**
     * Other current deployments sharing the pinned one's L1 chain and name registry: sign-in
     * accepts a passkey still bound to a rollup this profile has cut over from. A failed read stops
     * sign-in from concluding a passkey has no account, so it waits as long as a portal tuple.
     */
    retiredRollupSources: query<[], OxideEnvTuple[]>("retiredRollupSources", {
      load: (signal) =>
        withTimeout(
          Promise.all([
            loadRetiredRollupSources({ ...config.oxideProfile, network }),
            otherManifestSources.read(signal),
          ]).then(async ([listed, others]) => {
            if (!others.length) return listed
            const pinned = await tuple.read(signal)
            return [...listed, ...others.filter((source) => isRetiredRollupSource(source, pinned))]
          }),
          ASSET_TUPLE_TIMEOUT_MS,
        ),
    })(),
    /** Each other manifest's pinned entry for its version's portal: an earlier generation's. */
    otherManifestSources,
    manifestBridges: bridges,
    manifestDeployments: query<[], OxideDeployment[]>("manifestDeployments", {
      load: () => withTimeout(loadManifestDeployments(config), ASSET_TUPLE_TIMEOUT_MS),
    })(),
    portalTuple: (portal, expectedGitSha) => portalTuples(portal, expectedGitSha),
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
    tokenImmutables,
    tokenImmutablesOf,
    sipaPortalTerms: (route, token) =>
      portalTerms({ forwardingTable: route.forwardingTable, intent: route.intent }, token),
    tokenMetadata: query<[Address], { symbol: string; decimals: number }>("tokenMetadata", {
      load: async (token) => {
        const publicClient = client()
        const [symbol, decimals] = await Promise.all([
          publicClient.readContract({ address: token, abi: erc20Abi, functionName: "symbol" }),
          publicClient.readContract({ address: token, abi: erc20Abi, functionName: "decimals" }),
        ])
        return { symbol, decimals }
      },
    }),
    txAmountCap,
    currentTxAmountCap: query<[], bigint>("currentTxAmountCap", {
      load: async (signal) =>
        txAmountCap(requireTupleField(await tuple.read(signal), "portal") as Address).read(signal),
    })(),
    capacityKey: (rowToken) => capacityKeys(rowToken),
    portalDomain: query<[Address], PortalDomain>("portalDomain", {
      load: (portal) => portalContract(client(), portal).getPortalDomain(),
    }),
    bridgeOfToken: bridgeOf,
    withdrawalRails: keyedService(
      "withdrawalRails",
      { retry: "manual" },
      async (_args, _inputs, signal) => trackerRails(client(), await tuple.read(signal)),
    ),
    ...withdrawalReads(client, query),
    activeWithdrawalExecutor: query<[], WithdrawalExecutor>("activeWithdrawalExecutor", {
      load: async (signal) => {
        const { withdrawalExecutor } = await withdrawalFee()
        return withdrawalExecutor(reads, await tuple.read(signal))
      },
    })(),
    paylinkExecutor: paylinkExecutors,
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
      load: async (signal) => (await savingsPrices.read(signal))[0] ?? null,
      poll: HOLDING_PRICE_EVERY_MS,
      stale: HOLDING_PRICE_EVERY_MS,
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
