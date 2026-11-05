import { createPublicClient, type Address, type Hex, type PublicClient } from "viem"
import type { OxideEnvTuple } from "@obsidion/core/types"
import {
  bridgeOfTuple,
  feeTokenBridge,
  isRetiredRollupSource,
  loadOxideDeployment,
  loadRetiredRollupSources,
  type PinnedOxideDeployment,
} from "@obsidion/core/oxide"
import { readDeploymentTable } from "@obsidion/sdk"
import {
  fetchSignupResolverRecord,
  fixed,
  fleetSignerConnector,
  loadOxideManifestTuple,
  readyValue,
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
import { withdrawalReads } from "../features/withdraw/executorReads"
import { keyedRead, pageRead } from "../lib/once"
import { withTimeout } from "../lib/withTimeout"

// eslint-disable-next-line no-restricted-syntax -- ZKM-1778
const savings = () => import("../features/savings/savingsGateway")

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
 * The page's reads over `config`, the profile's class catalog `resolve`, and `primed`. Each read
 * is kept for the page unless it says otherwise, and its next demand reads a failed one again. The
 * tuple and the table come off one manifest fetch, so they always come from one republish.
 */
export function createPageChain(
  config: WebWalletConfig,
  resolve?: WebClassArtifactResolver,
  primed?: PrimedReads,
): PageChain {
  const { network } = config
  const client = () => l1PublicClient(config)
  // After an invalidation each fetch revalidates with the host, so a host `max-age` cannot delay
  // a feature.
  let revalidate = false
  const deployment = pageRead("oxideDeployment", async () =>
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
    : pageRead("oxideTuple", async () =>
        withRegistryController(config, (await readyValue(deployment)).pinned.tuple),
      )
  /** Kept for {@link DEPLOYMENT_TABLE_TTL_MS}; `fresh` reads again, for a quote about to be acted on. */
  const table = pageRead(
    "deploymentTable",
    async () => readDeploymentTable(client(), (await readyValue(deployment)).deployment),
    DEPLOYMENT_TABLE_TTL_MS,
  )
  const otherManifestSources = pageRead("otherManifestSources", () => {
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
  const bridges = pageRead("manifestBridges", async (signal) => {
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
  const txAmountCap = keyedRead("txAmountCap", (portal: Address, publicClient?: PublicClient) =>
    readWithRetry(() => portalContract(publicClient ?? client(), portal).getTxAmountCap()),
  )
  const connect = fleetSignerConnector(config.l1RpcUrl, config.l1Chain)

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
    feeTokenBridgeTuple: pageRead(
      "feeTokenBridgeTuple",
      async () => {
        const [pinned, { deployment: current }] = await Promise.all([
          readyValue(tuple),
          readyValue(deployment),
        ])
        const fee = feeTokenBridge(current)
        return !fee || lower(fee.portal) === lower(pinned.portal) ? pinned : fee.tuple
      },
      0,
    ),
    deploymentTable: ({ fresh } = {}) => (fresh && table.retry(), table),
    /**
     * The pinned table's rows, or after a repoint those of the earlier table an address committed
     * to. That table may route a token to a bridge the pinned deployment has since replaced or
     * dropped, so every bridge the manifests list is a candidate.
     */
    sipaDeploymentTable: keyedRead(
      "sipaDeploymentTable",
      async (forwardingTable: string) => {
        const { deployment: current } = await readyValue(deployment)
        if (current.forwardingTable?.toLowerCase() === lower(forwardingTable)) {
          return readyValue(table)
        }
        const pinnedPortals = new Set(current.bridges.map(({ portal }) => lower(portal)))
        const others = (await readyValue(reads.manifestBridges()))
          .filter(({ portal }) => !pinnedPortals.has(lower(portal)))
          .map(bridgeOfTuple)
        return readDeploymentTable(client(), {
          ...current,
          forwardingTable,
          bridges: [...current.bridges, ...others],
        })
      },
      { keepMs: 0 },
    ),
    /**
     * Other current deployments sharing the pinned one's L1 chain and name registry: sign-in
     * accepts a passkey still bound to a rollup this profile has cut over from. A failed read stops
     * sign-in from concluding a passkey has no account, so it waits as long as a portal tuple.
     */
    retiredRollupSources: pageRead("retiredRollupSources", () =>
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
    manifestBridges: ({ fresh } = {}) => {
      const stale = !complete && bridges.get().status !== "pending"
      if (fresh || stale) bridges.retry()
      return bridges
    },
    manifestDeployments: pageRead("manifestDeployments", () =>
      withTimeout(loadManifestDeployments(config), ASSET_TUPLE_TIMEOUT_MS),
    ),
    portalTuple: keyedRead("portalTuple", (portal: string, expectedGitSha?: string) =>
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
    oxideEnv: pageRead(
      "oxideEnv",
      async () => {
        const pinned = await readyValue(tuple)
        const publicClient = client()
        const record = await fetchSignupResolverRecord(publicClient, pinned, network)
        return oxideEnvOf(config, pinned, publicClient, record)
      },
      RESOLVER_OPERATOR_REUSE_MS,
    ),
    tokenImmutables: keyedRead("tokenImmutables", (portal: Address) =>
      readTokenImmutables(reads, client, portal),
    ),
    tokenImmutablesOf: keyedRead(
      "tokenImmutablesOf",
      async (token: string) => {
        const { portal } = await readyValue(reads.bridgeOfToken(token))
        return readyValue(reads.tokenImmutables(portal as Address))
      },
      { keepMs: 0 },
    ),
    txAmountCap,
    currentTxAmountCap: pageRead("currentTxAmountCap", async () =>
      readyValue(txAmountCap(requireTupleField(await readyValue(tuple), "portal") as Address)),
    ),
    portalDomain: keyedRead("portalDomain", (portal: Address) =>
      portalContract(client(), portal).getPortalDomain(),
    ),
    bridgeOfToken: keyedRead("bridgeOfToken", (token: string) => bridgeOfToken(reads, token), {
      keepMs: 0,
    }),
    ...withdrawalReads(client),
    /** Its deployment's fleet, sealing to the domain of the portal its immutables name. */
    teeSignerOfToken: keyedRead(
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
      { keepMs: 0 },
    ),
    /** One signer per fleet and portal domain: a `FleetSigner` re-pins itself when its enclave goes. */
    connectFleetSigner: keyedRead(
      "fleetSigner",
      (fleet: string, portal: Hex) => connect(fleet, portal),
      {
        key: (fleet, portal) => `${fleet}|${lower(portal)}`,
      },
    ),
    // Loaded on first read, so building the reads loads no Savings code.
    skySavings: pageRead(
      "skySavings",
      async () => (await (await savings()).readSkySavings({ config, chain: reads })) ?? null,
    ),
    savingsTuple: pageRead("savingsTuple", async () => (await savings()).savingsTuple(reads)),
    broadcasterArtifact: webBroadcasterArtifact(resolve),
    ensClient: () => {
      const chain = l1ChainFor(config.l1ChainId)
      if (!chain.contracts?.ensUniversalResolver) return null
      return createPublicClient({ chain, transport: l1Transport(config) })
    },
  }
  return reads
}
