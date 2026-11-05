import { createPublicClient, type Address } from "viem"
import type { OxideEnvTuple } from "@obsidion/core/types"
import {
  bridgeOfTuple,
  feeTokenBridge,
  isRetiredRollupSource,
  loadOxideDeployment,
  loadRetiredRollupSources,
  type OxideDeploymentTable,
  type PinnedOxideDeployment,
} from "@obsidion/core/oxide"
import { readDeploymentTable, type OxideTokenImmutables, type PortalDomain } from "@obsidion/sdk"
import {
  fetchSignupResolverRecord,
  fleetSignerConnector,
  loadOxideManifestTuple,
  sharedFleetSigners,
} from "@obsidion/front-core"
import { webBroadcasterArtifact, type WebClassArtifactResolver } from "../config/classArtifacts"
import { l1ChainFor, l1Transport, type WebWalletConfig } from "../config/env"
import {
  ASSET_TUPLE_TIMEOUT_MS,
  DEPLOYMENT_TABLE_TTL_MS,
  RESOLVER_OPERATOR_REUSE_MS,
  fleetUrl,
  l1PublicClient,
  loadManifestBridges,
  loadManifestDeployments,
  oxideEnvOf,
  requireTupleField,
  withRegistryController,
  type ResolverRecord,
} from "../config/oxideTuple"
import {
  bridgeOfToken,
  portalContract,
  readTokenImmutables,
  readWithRetry,
} from "../features/token/oxideToken"
import type { PageChain } from "../session/pageChain"
import { withdrawalReads } from "../features/withdraw/executorReads"
import { once, readOnce } from "../lib/once"
import { withTimeout } from "../lib/withTimeout"

// eslint-disable-next-line no-restricted-syntax -- ZKM-1778
const savings = () => import("../features/savings/savingsGateway")

/** What a page's reads start from in place of the manifest: the demo's fixtures. */
export interface PrimedReads {
  tuple: OxideEnvTuple
  deployment?: PinnedOxideDeployment
}

const lower = (address: string) => address.toLowerCase()

/**
 * The page's reads over `config`, the profile's class catalog `resolve`, and `primed`. Each read
 * is kept for the page, and a failed one is read again. The tuple and the table come off one
 * manifest fetch, so they always come from one republish.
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
  const fetchDeployment = () =>
    loadOxideDeployment({
      ...config.oxideProfile,
      network,
      ...(revalidate ? { cache: "no-cache" as const } : {}),
    })
  const primedDeployment = primed?.deployment
  let deployment = once(primedDeployment ? async () => primedDeployment : fetchDeployment)
  const tuple = once(async () =>
    primed ? primed.tuple : withRegistryController(config, (await deployment()).pinned.tuple),
  )
  let table: { at: number; read: Promise<OxideDeploymentTable> } | undefined
  const otherManifestSources = once(() => {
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
  let bridges: Promise<OxideEnvTuple[]> | undefined
  const portalTuples = new Map<string, Promise<OxideEnvTuple>>()
  let operator: { tuple: OxideEnvTuple; at: number; record: Promise<ResolverRecord> } | undefined
  const immutables = new Map<string, Promise<OxideTokenImmutables>>()
  const caps = new Map<string, Promise<bigint>>()
  const domains = new Map<string, Promise<PortalDomain>>()
  let fleetSigners: ReturnType<typeof sharedFleetSigners> | undefined

  const reads: PageChain = {
    oxideTuple: tuple,
    oxideDeployment: () => deployment(),
    /**
     * The next read fetches the manifest again, so a feature it gained, such as a migration
     * executor, is read in place. The tuple stays: the pinned bridge does not change when a feature
     * is added, and a repoint to another portal goes through the Reload prompt.
     */
    invalidateDeployment: () => {
      deployment = once(fetchDeployment)
      revalidate = true
    },
    /** The fee token's bridge, or the pinned one's own entry, which carries its overlay. */
    feeTokenBridgeTuple: async () => {
      const [pinned, { deployment: current }] = await Promise.all([tuple(), deployment()])
      const fee = feeTokenBridge(current)
      return !fee || lower(fee.portal) === lower(pinned.portal) ? pinned : fee.tuple
    },
    /** Kept for {@link DEPLOYMENT_TABLE_TTL_MS}; `fresh` reads again, for a quote about to be acted on. */
    deploymentTable: (opts = {}) => {
      if (opts.fresh || !table || Date.now() - table.at > DEPLOYMENT_TABLE_TTL_MS) {
        const made = {
          at: Date.now(),
          read: deployment().then((d) => readDeploymentTable(client(), d.deployment)),
        }
        table = made
        made.read.catch(() => {
          if (table === made) table = undefined
        })
      }
      return table.read
    },
    /**
     * The pinned table's rows, or after a repoint those of the earlier table an address committed
     * to. That table may route a token to a bridge the pinned deployment has since replaced or
     * dropped, so every bridge the manifests list is a candidate.
     */
    sipaDeploymentTable: async (forwardingTable) => {
      const { deployment: current } = await deployment()
      if (current.forwardingTable?.toLowerCase() === lower(forwardingTable)) {
        return reads.deploymentTable()
      }
      const pinnedPortals = new Set(current.bridges.map(({ portal }) => lower(portal)))
      const others = (await reads.manifestBridges())
        .filter(({ portal }) => !pinnedPortals.has(lower(portal)))
        .map(bridgeOfTuple)
      return readDeploymentTable(client(), {
        ...current,
        forwardingTable,
        bridges: [...current.bridges, ...others],
      })
    },
    /**
     * Other current deployments sharing the pinned one's L1 chain and name registry: sign-in
     * accepts a passkey still bound to a rollup this profile has cut over from. A failed read stops
     * sign-in from concluding a passkey has no account, so it waits as long as a portal tuple.
     */
    retiredRollupSources: once(() =>
      withTimeout(
        Promise.all([
          loadRetiredRollupSources({ ...config.oxideProfile, network }),
          otherManifestSources(),
        ]).then(async ([listed, others]) => {
          if (!others.length) return listed
          const pinned = await tuple()
          return [...listed, ...others.filter((source) => isRetiredRollupSource(source, pinned))]
        }),
        ASSET_TUPLE_TIMEOUT_MS,
      ),
    ),
    /** Each other manifest's pinned entry for its version's portal: an earlier generation's. */
    otherManifestSources,
    /** A list missing another manifest's bridges is not kept. */
    manifestBridges: (opts = {}) => {
      if (opts.fresh || !bridges) {
        let complete = true
        const made = withTimeout(
          Promise.all([
            loadManifestBridges(config.oxideProfile.manifestUrl),
            otherManifestSources().catch(() => {
              complete = false
              return []
            }),
          ]).then(([listed, others]) => [...listed, ...others]),
          ASSET_TUPLE_TIMEOUT_MS,
        )
        bridges = made
        const drop = () => {
          if (bridges === made) bridges = undefined
        }
        made.then(() => complete || drop(), drop)
      }
      return bridges
    },
    manifestDeployments: once(() =>
      withTimeout(loadManifestDeployments(config), ASSET_TUPLE_TIMEOUT_MS),
    ),
    portalTuple: (portal, expectedGitSha) =>
      readOnce(portalTuples, lower(portal), () =>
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
    /** The resolver operator is reused for {@link RESOLVER_OPERATOR_REUSE_MS}. */
    oxideEnv: async () => {
      const pinned = await tuple()
      const publicClient = client()
      if (operator?.tuple !== pinned || Date.now() - operator.at > RESOLVER_OPERATOR_REUSE_MS) {
        const made = {
          tuple: pinned,
          at: Date.now(),
          record: fetchSignupResolverRecord(publicClient, pinned, network),
        }
        operator = made
        made.record.catch(() => {
          if (operator === made) operator = undefined
        })
      }
      return oxideEnvOf(config, pinned, publicClient, await operator.record)
    },
    tokenImmutables: (portal) =>
      readOnce(immutables, lower(portal), () => readTokenImmutables(reads, client, portal)),
    tokenImmutablesOf: async (token) =>
      reads.tokenImmutables((await reads.bridgeOfToken(token)).portal as Address),
    txAmountCap: (portal, publicClient) =>
      readOnce(caps, lower(portal), () =>
        readWithRetry(() => portalContract(publicClient ?? client(), portal).getTxAmountCap()),
      ),
    currentTxAmountCap: async () =>
      reads.txAmountCap(requireTupleField(await tuple(), "portal") as Address),
    portalDomain: (portal) =>
      readOnce(domains, lower(portal), () => portalContract(client(), portal).getPortalDomain()),
    bridgeOfToken: (token) => bridgeOfToken(reads, token),
    ...withdrawalReads(client),
    /** Its deployment's fleet, sealing to the domain of the portal its immutables name. */
    teeSignerOfToken: async (token) => {
      const [bridge, { portal }] = await Promise.all([
        reads.bridgeOfToken(token),
        reads.tokenImmutablesOf(token),
      ])
      return reads.connectFleetSigner(fleetUrl(config, bridge), portal.toString() as Address)
    },
    connectFleetSigner: (fleet, portal) => {
      fleetSigners ??= sharedFleetSigners(fleetSignerConnector(config.l1RpcUrl, config.l1Chain))
      return fleetSigners(fleet, portal)
    },
    // Loaded on first read, so building the reads loads no Savings code.
    skySavings: once(async () => (await savings()).readSkySavings({ config, chain: reads })),
    savingsTuple: async () => (await savings()).savingsTuple(reads),
    broadcasterArtifact: webBroadcasterArtifact(resolve),
    ensClient: () => {
      const chain = l1ChainFor(config.l1ChainId)
      if (!chain.contracts?.ensUniversalResolver) return null
      return createPublicClient({ chain, transport: l1Transport(config) })
    },
  }
  return reads
}
