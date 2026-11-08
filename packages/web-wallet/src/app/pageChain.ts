import { createPublicClient, erc20Abi, type Address, type Hex, type PublicClient } from "viem"
import type { OxideEnvTuple } from "@obsidion/core/types"
import {
  bridgeOfTuple,
  feeTokenBridge,
  isRetiredRollupSource,
  loadOxideDeployment,
  loadRetiredRollupSources,
  type PinnedOxideDeployment,
} from "@obsidion/core/oxide"
import { readDeploymentTable, readSipaPortalTerms } from "@obsidion/sdk"
import {
  resource,
  ensNames,
  deploymentScans,
  fetchSignupResolverRecord,
  fixed,
  fleetSignerConnector,
  keyedResource,
  ON_START,
  loadOxideManifestTuple,
  readyValue,
  sipaIntentName,
  sipaRouteKey,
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
import type { PageChain } from "../session/pageChain"
import { resolveTagViaRegistry } from "../features/contacts/registryResolution"
import { trackerRails, withdrawalReads } from "../features/withdraw/executorReads"
import { withTimeout } from "../lib/withTimeout"

// eslint-disable-next-line no-restricted-syntax -- ZKM-1778
const savings = () => import("../features/savings/savingsGateway")
const depositFacts = () => import("../features/sipa/loadDepositFacts")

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
 * read is kept for the page unless its `keep` says otherwise, and its next start reads a failed one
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
  // eslint-disable-next-line local/legacy-read -- ZKM-1914
  const deployment = resource("oxideDeployment", ON_START, async () =>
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
    : // eslint-disable-next-line local/legacy-read -- ZKM-1914
      resource("oxideTuple", ON_START, async () =>
        // eslint-disable-next-line local/legacy-read -- ZKM-1914
        withRegistryController(config, (await readyValue(deployment)).pinned.tuple),
      )
  // eslint-disable-next-line local/legacy-read -- ZKM-1914
  const table = resource(
    "deploymentTable",
    // eslint-disable-next-line local/legacy-read -- ZKM-1914
    { ...ON_START, keep: DEPLOYMENT_TABLE_TTL_MS },
    // eslint-disable-next-line local/legacy-read -- ZKM-1914
    async () => readDeploymentTable(client(), (await readyValue(deployment)).deployment),
  )
  // eslint-disable-next-line local/legacy-read -- ZKM-1914
  const otherManifestSources = resource("otherManifestSources", ON_START, () => {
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
  // eslint-disable-next-line local/legacy-read -- ZKM-1914
  const bridges = resource("manifestBridges", ON_START, async (_, { signal }) => {
    let listedAll = true
    const [listed, others] = await withTimeout(
      Promise.all([
        loadManifestBridges(config.oxideProfile.manifestUrl),
        // eslint-disable-next-line local/legacy-read -- ZKM-1914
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
  // eslint-disable-next-line local/legacy-read -- ZKM-1914
  const txAmountCap = keyedResource("txAmountCap", (portal: Address, publicClient?: PublicClient) =>
    readWithRetry(() => portalContract(publicClient ?? client(), portal).getTxAmountCap()),
  )
  const connect = fleetSignerConnector(config.l1RpcUrl, config.l1Chain)
  // eslint-disable-next-line local/legacy-read -- ZKM-1914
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
    // eslint-disable-next-line local/legacy-read -- ZKM-1914
    feeTokenBridgeTuple: resource("feeTokenBridgeTuple", { ...ON_START, keep: 0 }, async () => {
      const [pinned, { deployment: current }] = await Promise.all([
        // eslint-disable-next-line local/legacy-read -- ZKM-1914
        readyValue(tuple),
        // eslint-disable-next-line local/legacy-read -- ZKM-1914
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
    // eslint-disable-next-line local/legacy-read -- ZKM-1914
    sipaDeploymentTable: keyedResource(
      "sipaDeploymentTable",
      async (forwardingTable: string) => {
        // eslint-disable-next-line local/legacy-read -- ZKM-1914
        const { deployment: current } = await readyValue(deployment)
        if (current.forwardingTable?.toLowerCase() === lower(forwardingTable)) {
          // eslint-disable-next-line local/legacy-read -- ZKM-1914
          return readyValue(table)
        }
        const pinnedPortals = new Set(current.bridges.map(({ portal }) => lower(portal)))
        // eslint-disable-next-line local/legacy-read -- ZKM-1914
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
    // eslint-disable-next-line local/legacy-read -- ZKM-1914
    retiredRollupSources: resource("retiredRollupSources", ON_START, () =>
      withTimeout(
        Promise.all([
          loadRetiredRollupSources({ ...config.oxideProfile, network }),
          // eslint-disable-next-line local/legacy-read -- ZKM-1914
          readyValue(otherManifestSources),
        ]).then(async ([listed, others]) => {
          if (!others.length) return listed
          // eslint-disable-next-line local/legacy-read -- ZKM-1914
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
      start: () =>
        !complete && bridges.get().status === "ready" ? bridges.retry() : bridges.start(),
      refresh: () => bridges.retry(),
    },
    // eslint-disable-next-line local/legacy-read -- ZKM-1914
    manifestDeployments: resource("manifestDeployments", ON_START, () =>
      withTimeout(loadManifestDeployments(config), ASSET_TUPLE_TIMEOUT_MS),
    ),
    // eslint-disable-next-line local/legacy-read -- ZKM-1914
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
    // eslint-disable-next-line local/legacy-read -- ZKM-1914
    oxideEnv: resource("oxideEnv", { ...ON_START, keep: RESOLVER_OPERATOR_REUSE_MS }, async () => {
      // eslint-disable-next-line local/legacy-read -- ZKM-1914
      const pinned = await readyValue(tuple)
      const publicClient = client()
      const record = await fetchSignupResolverRecord(scans, publicClient, pinned, network)
      return oxideEnvOf(config, pinned, publicClient, record)
    }),
    // eslint-disable-next-line local/legacy-read -- ZKM-1914
    tokenImmutables: keyedResource("tokenImmutables", (portal: Address) =>
      readTokenImmutables(reads, client, portal),
    ),
    // eslint-disable-next-line local/legacy-read -- ZKM-1914
    tokenImmutablesOf: keyedResource(
      "tokenImmutablesOf",
      async (token: string) => {
        // eslint-disable-next-line local/legacy-read -- ZKM-1914
        const { portal } = await readyValue(reads.bridgeOfToken(token))
        // eslint-disable-next-line local/legacy-read -- ZKM-1914
        return readyValue(reads.tokenImmutables(portal as Address))
      },
      { keep: 0 },
    ),
    sipaPortalTerms: (route, token) =>
      portalTerms(`${sipaRouteKey(route)}|${token?.toLowerCase() ?? ""}`, route, token),
    // eslint-disable-next-line local/legacy-read -- ZKM-1914
    tokenMetadata: keyedResource("tokenMetadata", async (token: Address) => {
      const publicClient = client()
      const [symbol, decimals] = await Promise.all([
        publicClient.readContract({ address: token, abi: erc20Abi, functionName: "symbol" }),
        publicClient.readContract({ address: token, abi: erc20Abi, functionName: "decimals" }),
      ])
      return { symbol, decimals }
    }),
    txAmountCap,
    // eslint-disable-next-line local/legacy-read -- ZKM-1914
    currentTxAmountCap: resource("currentTxAmountCap", ON_START, async () =>
      // eslint-disable-next-line local/legacy-read -- ZKM-1914
      readyValue(txAmountCap(requireTupleField(await readyValue(tuple), "portal") as Address)),
    ),
    // eslint-disable-next-line local/legacy-read -- ZKM-1914
    portalDomain: keyedResource("portalDomain", (portal: Address) =>
      portalContract(client(), portal).getPortalDomain(),
    ),
    // eslint-disable-next-line local/legacy-read -- ZKM-1914
    bridgeOfToken: keyedResource("bridgeOfToken", (token: string) => bridgeOfToken(reads, token), {
      keep: 0,
    }),
    // eslint-disable-next-line local/legacy-read -- ZKM-1914
    withdrawalRails: resource("withdrawalRails", ON_START, async () =>
      // eslint-disable-next-line local/legacy-read -- ZKM-1914
      trackerRails(client(), await readyValue(tuple)),
    ),
    ...withdrawalReads(client),
    /** Its deployment's fleet, sealing to the domain of the portal its immutables name. */
    // eslint-disable-next-line local/legacy-read -- ZKM-1914
    teeSignerOfToken: keyedResource(
      "teeSignerOfToken",
      async (token: string) => {
        const [bridge, { portal }] = await Promise.all([
          // eslint-disable-next-line local/legacy-read -- ZKM-1914
          readyValue(reads.bridgeOfToken(token)),
          // eslint-disable-next-line local/legacy-read -- ZKM-1914
          readyValue(reads.tokenImmutablesOf(token)),
        ])
        // eslint-disable-next-line local/legacy-read -- ZKM-1914
        return readyValue(
          reads.connectFleetSigner(fleetUrl(config, bridge), portal.toString() as Address),
        )
      },
      { keep: 0 },
    ),
    /** One signer per fleet and portal domain: a `FleetSigner` re-pins itself when its enclave goes. */
    // eslint-disable-next-line local/legacy-read -- ZKM-1914
    connectFleetSigner: keyedResource(
      "fleetSigner",
      (fleet: string, portal: Hex) => connect(fleet, portal),
      {
        key: (fleet, portal) => `${fleet}|${lower(portal)}`,
      },
    ),
    // Loaded on first read, so building the reads loads no Savings code.
    // eslint-disable-next-line local/legacy-read -- ZKM-1914
    skySavings: resource(
      "skySavings",
      // eslint-disable-next-line local/legacy-read -- ZKM-1914
      ON_START,
      async () => (await (await savings()).readSkySavings({ config, chain: reads })) ?? null,
    ),
    // eslint-disable-next-line local/legacy-read -- ZKM-1914
    savingsTuple: resource("savingsTuple", ON_START, async () =>
      (await savings()).savingsTuple(reads),
    ),
    // eslint-disable-next-line local/legacy-read -- ZKM-1914
    tagResolution: keyedResource(
      "tagResolution",
      (tag: string) => resolveTagViaRegistry({ config, chain: reads }, tag),
      { keep: 0 },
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
