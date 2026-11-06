import { createPublicClient, erc20Abi, type Address, type Hex, type PublicClient } from "viem"
import type { OxideEnvTuple } from "@obsidion/core/types"
import {
  bridgeOfTuple,
  feeTokenBridge,
  tableRowByToken,
  isRetiredRollupSource,
  loadOxideDeployment,
  loadRetiredRollupSources,
  type PinnedOxideDeployment,
} from "@obsidion/core/oxide"
import { readDeploymentTable, readSipaPortalTerms } from "@obsidion/sdk"
import type { SipaIntentName } from "@obsidion/core/oxide"
import {
  DEFAULT_PORTAL_CAPACITY_POLICY,
  ensNames,
  deploymentScans,
  fetchSignupResolverRecord,
  fixed,
  fleetSignerConnector,
  keyedResource,
  ON_DEMAND,
  loadOxideManifestTuple,
  readyValue,
  resource,
  sipaIntentName,
  sipaRouteKey,
  valueOf,
  type Resource,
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
  requireTupleField,
  withRegistryController,
} from "../config/oxideTuple"
import {
  bridgeOfToken,
  portalContract,
  readTokenImmutables,
  readWithRetry,
} from "../features/token/oxideToken"
import type { PageChain, PageFacts } from "../session/pageChain"
import type { WebAlphaAuthService } from "../platform/auth/WebAlphaAuthService"
import { bestEffort } from "@obsidion/core/errors"
import type { ArrivalGrid } from "../features/deposit/depositArrival"
import type { AztecNode } from "@aztec-labs/aztec.js/node"
import { activeCapacityKey } from "../features/deposit/capacityStore"
import { resolveTagViaRegistry } from "../features/contacts/registryResolution"
import { trackerRails, withdrawalReads } from "../features/withdraw/executorReads"
import { withdrawalExecutor } from "../features/withdraw/withdrawalFee"
import { paylinkTuple } from "../features/paylink/paylinkSource"
import { retiredRollupMajor } from "../platform/sourceGeneration"
import { withTimeout } from "../lib/withTimeout"

// eslint-disable-next-line no-restricted-syntax -- ZKM-1778
const savings = () => import("../features/savings/savingsGateway")
const depositFacts = () => import("../features/sipa/loadDepositFacts")
const depositArrival = () => import("../features/deposit/depositArrival")

/**
 * The slot grid off the node of `wallet` once it opens; a demand reads a failed one again. A
 * demand never opens the wallet.
 */
export function slotGrid(wallet: Resource<{ node: AztecNode }>): Resource<ArrivalGrid> {
  const spec = { ...ON_DEMAND, changes: wallet.subscribe }
  return resource("slotGrid", spec, async () => {
    const node = valueOf(wallet)?.node
    return node && (await depositArrival()).loadArrivalGrid(node)
  })
}

/** Whether this laptop can reach a phone for a passkey; a probe that throws reads as unknown. */
export const phoneReach = (auth: Pick<WebAlphaAuthService, "probePhoneReach">) =>
  resource(
    "phoneReach",
    ON_DEMAND,
    async () => (await bestEffort("unknown", auth.probePhoneReach())) ?? "unknown",
  )

/** How long the accepted tokens wait before a failed read is read again, doubling to 5 min. */
export const DEPOSIT_TOKENS_RETRY_MS = 5_000

/**
 * What a SIPA of the pinned table accepts for each intent. A failure retries; a reader that opens
 * after the table's reuse window reads it again, so a changed route shows.
 */
export const depositTokenReads = (
  page: PageFacts,
  load = async (intent: SipaIntentName) => (await depositFacts()).loadDepositTokens(page, intent),
) =>
  keyedResource("depositTokens", load, {
    keep: DEPLOYMENT_TABLE_TTL_MS,
    backoff: { baseMs: DEPOSIT_TOKENS_RETRY_MS, maxMs: 300_000 },
  })

/** What a page's reads start from in place of the manifest: the demo's fixtures. */
export interface PrimedReads {
  tuple: OxideEnvTuple
  deployment?: PinnedOxideDeployment
}

const lower = (address: string) => address.toLowerCase()

/** How long a read of the table's rows is reused. The owner can change a row at any time. */
export const DEPLOYMENT_TABLE_TTL_MS = 30_000

/** How long a resolver-operator selection is reused. Selecting one scans the deployment's whole
 *  operator log history, and the tag step starts it ahead of the claim. */
export const RESOLVER_OPERATOR_REUSE_MS = 5 * 60_000

/**
 * The page's chain reads over `config`, the profile's class catalog `resolve`, and `primed`. Each
 * read is kept for the page unless its `keep` says otherwise, and its next demand reads a failed one
 * again. The tuple and the table come off one manifest fetch, so they always come from one republish.
 */
export function createPageChain(
  config: WebWalletConfig,
  resolve?: WebClassArtifactResolver,
  primed?: PrimedReads,
): PageChain {
  const { network } = config
  const client = () => l1PublicClient(config)
  const scans = deploymentScans()
  // After an invalidation each fetch revalidates with the host, so a host `max-age` cannot delay
  // a feature.
  let revalidate = false
  const deployment = resource("oxideDeployment", ON_DEMAND, async () =>
    !revalidate && primed?.deployment
      ? primed.deployment
      : loadOxideDeployment({
          ...config.oxideProfile,
          network,
          ...(revalidate ? { cache: "no-cache" as const } : {}),
        }),
  )
  const tuple = primed
    ? fixed("oxideTuple", primed.tuple)
    : resource("oxideTuple", ON_DEMAND, async () =>
        withRegistryController(config, (await readyValue(deployment)).pinned.tuple),
      )
  const table = resource(
    "deploymentTable",
    { ...ON_DEMAND, keep: DEPLOYMENT_TABLE_TTL_MS },
    async () => readDeploymentTable(client(), (await readyValue(deployment)).deployment),
  )
  const otherManifestSources = resource("otherManifestSources", ON_DEMAND, () => {
    const pins = (config.sourceRollups ?? []).flatMap((rollup) =>
      rollup.manifestUrl === config.oxideProfile.manifestUrl
        ? []
        : rollup.pins.map((pin) => ({ ...pin, manifestUrl: rollup.manifestUrl })),
    )
    return withTimeout(
      Promise.all(pins.map((pin) => loadOxideManifestTuple({ ...pin, network }))),
      ASSET_TUPLE_TIMEOUT_MS,
    )
  })
  // A list missing another manifest's bridges is not kept.
  let complete = true
  const bridges = resource("manifestBridges", ON_DEMAND, async (_, { signal }) => {
    let listedAll = true
    const [listed, others] = await withTimeout(
      Promise.all([
        loadManifestBridges(config.oxideProfile.manifestUrl),
        readyValue(otherManifestSources).catch(() => {
          listedAll = false
          return []
        }),
      ]),
      ASSET_TUPLE_TIMEOUT_MS,
    )
    if (!signal.aborted) complete = listedAll
    return [...listed, ...others]
  })
  const txAmountCap = keyedResource("txAmountCap", (portal: Address, publicClient?: PublicClient) =>
    readWithRetry(() => portalContract(publicClient ?? client(), portal).getTxAmountCap()),
  )
  const connect = fleetSignerConnector(config.l1RpcUrl, config.l1Chain)
  const portalTerms = keyedResource(
    "sipaPortalTerms",
    async (_row: string, route: SipaRecordRoute, token: string | undefined) => {
      const { loadDepositTokens, settlementToken } = await depositFacts()
      const tokens = await loadDepositTokens({ config, chain: reads }, sipaIntentName(route.intent))
      return readSipaPortalTerms(client(), {
        ...route,
        token: settlementToken(tokens, token) ?? tokens.settlement.address,
      })
    },
  )

  // A failed read retries after the capacity poll's interval, doubling to 5 min, so a failed
  // manifest fetch does not stick until a reload.
  const capacityKey = keyedResource(
    "capacityKey",
    (rowToken: string) => activeCapacityKey({ config, chain: reads }, rowToken || undefined),
    { backoff: { baseMs: DEFAULT_PORTAL_CAPACITY_POLICY.refreshMs, maxMs: 300_000 } },
  )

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
      deployment.retry()
    },
    /** The fee token's bridge, or the pinned one's own entry, which carries its overlay. */
    feeTokenBridgeTuple: resource("feeTokenBridgeTuple", { ...ON_DEMAND, keep: 0 }, async () => {
      const [pinned, { deployment: current }] = await Promise.all([
        readyValue(tuple),
        readyValue(deployment),
      ])
      const fee = feeTokenBridge(current)
      return !fee || lower(fee.portal) === lower(pinned.portal) ? pinned : fee.tuple
    }),
    deploymentTable: { ...table, refresh: () => table.retry() },
    /**
     * The pinned table's rows, or after a repoint those of the earlier table an address committed
     * to. That table may route a token to a bridge the pinned deployment has since replaced or
     * dropped, so every bridge the manifests list is a candidate.
     */
    sipaDeploymentTable: keyedResource(
      "sipaDeploymentTable",
      async (forwardingTable: string) => {
        const { deployment: current } = await readyValue(deployment)
        if (current.forwardingTable?.toLowerCase() === lower(forwardingTable)) {
          return readyValue(table)
        }
        const pinnedPortals = new Set(current.bridges.map(({ portal }) => lower(portal)))
        const others = (await readyValue(reads.manifestBridges))
          .filter(({ portal }) => !pinnedPortals.has(lower(portal)))
          .map(bridgeOfTuple)
        return readDeploymentTable(client(), {
          ...current,
          forwardingTable,
          bridges: [...current.bridges, ...others],
        })
      },
      { keep: 0 },
    ),
    /**
     * Other current deployments sharing the pinned one's L1 chain and name registry: sign-in
     * accepts a passkey still bound to a rollup this profile has cut over from. A failed read stops
     * sign-in from concluding a passkey has no account, so it waits as long as a portal tuple.
     */
    retiredRollupSources: resource("retiredRollupSources", ON_DEMAND, () =>
      withTimeout(
        Promise.all([
          loadRetiredRollupSources({ ...config.oxideProfile, network }),
          readyValue(otherManifestSources),
        ]).then(async ([listed, others]) => {
          if (!others.length) return listed
          const pinned = await readyValue(tuple)
          return [...listed, ...others.filter((source) => isRetiredRollupSource(source, pinned))]
        }),
        ASSET_TUPLE_TIMEOUT_MS,
      ),
    ),
    /** Each other manifest's pinned entry for its version's portal: an earlier generation's. */
    otherManifestSources,
    manifestBridges: {
      ...bridges,
      demand: () =>
        !complete && bridges.get().status === "ready" ? bridges.retry() : bridges.demand(),
      refresh: () => bridges.retry(),
    },
    manifestDeployments: resource("manifestDeployments", ON_DEMAND, () =>
      withTimeout(loadManifestDeployments(config), ASSET_TUPLE_TIMEOUT_MS),
    ),
    portalTuple: keyedResource("portalTuple", (portal: string, expectedGitSha?: string) =>
      withTimeout(
        loadOxideManifestTuple({
          manifestUrl: config.oxideProfile.manifestUrl,
          portal,
          ...(expectedGitSha ? { expectedGitSha } : {}),
          network,
        }),
        ASSET_TUPLE_TIMEOUT_MS,
      ),
    ),
    /** Kept for {@link RESOLVER_OPERATOR_REUSE_MS}: the resolver operator is reused that long. */
    oxideEnv: resource("oxideEnv", { ...ON_DEMAND, keep: RESOLVER_OPERATOR_REUSE_MS }, async () => {
      const pinned = await readyValue(tuple)
      const publicClient = client()
      const record = await fetchSignupResolverRecord(scans, publicClient, pinned, network)
      return oxideEnvOf(config, pinned, publicClient, record)
    }),
    tokenImmutables: keyedResource("tokenImmutables", (portal: Address) =>
      readTokenImmutables(reads, client, portal),
    ),
    tokenImmutablesOf: keyedResource(
      "tokenImmutablesOf",
      async (token: string) => {
        const { portal } = await readyValue(reads.bridgeOfToken(token))
        return readyValue(reads.tokenImmutables(portal as Address))
      },
      { keep: 0 },
    ),
    sipaPortalTerms: (route, token) =>
      portalTerms(`${sipaRouteKey(route)}|${token?.toLowerCase() ?? ""}`, route, token),
    tokenMetadata: keyedResource("tokenMetadata", async (token: Address) => {
      const publicClient = client()
      const [symbol, decimals] = await Promise.all([
        publicClient.readContract({ address: token, abi: erc20Abi, functionName: "symbol" }),
        publicClient.readContract({ address: token, abi: erc20Abi, functionName: "decimals" }),
      ])
      return { symbol, decimals }
    }),
    txAmountCap,
    // Its own read, so a table read again for another reader leaves the cap in place.
    rowTxAmountCap: keyedResource(
      "rowTxAmountCap",
      async (token: string) =>
        tableRowByToken(await readyValue(table), token.toLowerCase())?.txAmountCap ?? null,
      { keep: DEPLOYMENT_TABLE_TTL_MS },
    ),
    currentTxAmountCap: resource("currentTxAmountCap", ON_DEMAND, async () =>
      readyValue(txAmountCap(requireTupleField(await readyValue(tuple), "portal") as Address)),
    ),
    capacityKey: (rowToken) => capacityKey(rowToken ?? ""),
    portalDomain: keyedResource("portalDomain", (portal: Address) =>
      portalContract(client(), portal).getPortalDomain(),
    ),
    bridgeOfToken: keyedResource("bridgeOfToken", (token: string) => bridgeOfToken(reads, token), {
      keep: 0,
    }),
    activeWithdrawalExecutor: resource("activeWithdrawalExecutor", ON_DEMAND, async () =>
      withdrawalExecutor(reads, await readyValue(tuple)),
    ),
    paylinkExecutor: keyedResource("paylinkExecutor", async (token: string) =>
      withdrawalExecutor(reads, await paylinkTuple({ config, chain: reads }, token)),
    ),
    withdrawalRails: resource("withdrawalRails", ON_DEMAND, async () =>
      trackerRails(client(), await readyValue(tuple)),
    ),
    ...withdrawalReads(client),
    /** Its deployment's fleet, sealing to the domain of the portal its immutables name. */
    teeSignerOfToken: keyedResource(
      "teeSignerOfToken",
      async (token: string) => {
        const [bridge, { portal }] = await Promise.all([
          readyValue(reads.bridgeOfToken(token)),
          readyValue(reads.tokenImmutablesOf(token)),
        ])
        return readyValue(
          reads.connectFleetSigner(fleetUrl(config, bridge), portal.toString() as Address),
        )
      },
      { keep: 0 },
    ),
    /** One signer per fleet and portal domain: a `FleetSigner` re-pins itself when its enclave goes. */
    connectFleetSigner: keyedResource(
      "fleetSigner",
      (fleet: string, portal: Hex) => connect(fleet, portal),
      {
        key: (fleet, portal) => `${fleet}|${lower(portal)}`,
      },
    ),
    // Loaded on first read, so building the reads loads no Savings code.
    skySavings: resource(
      "skySavings",
      ON_DEMAND,
      async () => (await (await savings()).readSkySavings({ config, chain: reads })) ?? null,
    ),
    savingsTuple: resource("savingsTuple", ON_DEMAND, async () =>
      (await savings()).savingsTuple(reads),
    ),
    tagResolution: keyedResource(
      "tagResolution",
      (tag: string) => resolveTagViaRegistry({ config, chain: reads }, tag),
      { keep: 0 },
    ),
    retiredRollupMajor: keyedResource(
      "retiredRollupMajor",
      async (address: string) => (await retiredRollupMajor(config, address)) ?? null,
    ),
    broadcasterArtifact: webBroadcasterArtifact(resolve),
    ensClient: () => {
      const chain = l1ChainFor(config.l1ChainId)
      if (!chain.contracts?.ensUniversalResolver) return null
      return createPublicClient({ chain, transport: l1Transport(config) })
    },
    ensName: ensNames(() => reads.ensClient()),
    scans,
  }
  return reads
}
