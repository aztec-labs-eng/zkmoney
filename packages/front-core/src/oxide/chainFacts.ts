import { erc20Abi, type Address, type PublicClient } from "viem"
import { bestEffort } from "@obsidion/core/errors"
import { Network } from "@obsidion/core/constants"
import type { OxideEnvProfile, OxideEnvTuple } from "@obsidion/core/types"
import {
  assertRelayContracts,
  bridgeOfTuple,
  feeTokenBridge,
  fetchOxideManifest,
  isRetiredRollupSource,
  loadOxideDeployment,
  manifestBridges,
  manifestDeployment,
  manifestRetiredRollupSources,
  manifestTuple,
  oxideManifestDeployments,
  pinnedEntryPolicy,
  type OxideDeployment,
  type OxideDeploymentTable,
  type PinnedOxideDeployment,
  sipaGenerations,
} from "@obsidion/core/oxide"
import { readDeploymentTable, type OxideTokenImmutables, type PortalDomain } from "@obsidion/sdk"
import type { QueryEntry, QueryFactory } from "../engine/runtime/query"
import { within } from "../engine/runtime/runtime"
import { bridgeOfToken, portalContract, readTokenImmutables } from "./oxideToken"
import { isNativeEth, NATIVE_ETH } from "./sipaFunding"

/** How long one manifest fetch may take before a later read fetches again. */
export const ASSET_TUPLE_TIMEOUT_MS = 20_000

/**
 * How long one fetch of a manifest serves every read of it: the boot's readers share one, and a
 * read after it sees a republish.
 */
export const MANIFEST_REUSE_MS = 30_000

/** How long a read of the table's rows is reused. The owner can change a row at any time. */
export const DEPLOYMENT_TABLE_TTL_MS = 30_000

/** How often the Reload check reads the live profile and the manifest while a view subscribes. */
export const OUT_OF_DATE_POLL_MS = 5 * 60_000

/** A portal read a view subscribes to is tried again on this backoff while it stays subscribed. */
const PORTAL_READ_RETRY = { baseMs: 1_000, maxMs: 30_000 }

/** What the chain facts read: the network, the pinned manifest and the rollups a cutover left. */
export interface ChainFactsConfig {
  network: Network
  oxideProfile: OxideEnvProfile
  sourceRollups?: readonly {
    manifestUrl: string
    pins: readonly { portal: string; expectedGitSha?: string }[]
  }[]
}

/** What a page's reads start from in place of the manifest: the demo's fixtures. */
export interface PrimedReads {
  tuple: OxideEnvTuple
  deployment?: PinnedOxideDeployment
}

/**
 * The page's deployment and token facts: every session of the page shares one manifest fetch, so
 * the tuple and the table come from one republish. A member that takes arguments is a keyed read:
 * it returns one entry per key.
 */
export interface ChainFacts {
  /** The pinned bridge's tuple, as the page booted with it. */
  oxideTuple: QueryEntry<OxideEnvTuple>
  /** The live profile pins another portal, or the manifest another tuple: the page is out of date. */
  outOfDate: QueryEntry<boolean>
  /** The pinned deployment with every bridge. */
  oxideDeployment: QueryEntry<PinnedOxideDeployment>
  /** Fetches the deployment again, revalidating with the host from then on. */
  invalidateDeployment(): void
  /** The fee token's bridge, where registrations and metadata updates settle. */
  feeTokenBridgeTuple: QueryEntry<OxideEnvTuple>
  /** The pinned table's rows. */
  deploymentTable: QueryEntry<OxideDeploymentTable>
  /** The table a SIPA's forwarding table commits to. */
  sipaDeploymentTable(forwardingTable: string): QueryEntry<OxideDeploymentTable>
  /** The retired rollups' tuples. */
  retiredRollupSources: QueryEntry<OxideEnvTuple[]>
  /** The manifests' other live deployments. */
  otherManifestSources: QueryEntry<OxideEnvTuple[]>
  /** Every bridge the manifests list. */
  manifestBridges: QueryEntry<OxideEnvTuple[]>
  /** Every deployment the manifest lists. */
  manifestDeployments: QueryEntry<OxideDeployment[]>
  /** The manifest tuple of `portal`. */
  portalTuple(portal: string, expectedGitSha?: string): QueryEntry<OxideEnvTuple>
  /** The immutables of the token `portal` binds. */
  tokenImmutables(portal: Address): QueryEntry<OxideTokenImmutables>
  /** The published immutables of `token`, checked against its portal. */
  tokenImmutablesOf(token: string): QueryEntry<OxideTokenImmutables>
  /** `token`'s ERC-20 symbol and decimals, both immutable. */
  tokenMetadata(token: Address): QueryEntry<{ symbol: string; decimals: number }>
  /** The portal's `TX_AMOUNT_CAP()`. */
  txAmountCap(portal: Address): QueryEntry<bigint>
  /** The pinned deployment's `TX_AMOUNT_CAP()`. */
  currentTxAmountCap: QueryEntry<bigint>
  /** The domain withdrawal messages of `portal` hash under. */
  portalDomain(portal: Address): QueryEntry<PortalDomain>
  /** The manifest bridge that lists `token`. */
  bridgeOfToken(token: string): QueryEntry<OxideEnvTuple>
}

const lower = (address: string) => address.toLowerCase()

/**
 * What a republish changes in place: its time, the commit it was published from, and the features
 * `invalidateDeployment` reads.
 */
const REPUBLISHED: ReadonlySet<string> = new Set<keyof OxideEnvTuple>([
  "timestamp",
  "gitSha",
  "features",
])

/**
 * `live` differs from `booted` in a field the page does not read again in place. A `live` older
 * than `booted` is a lagging CDN copy, not a roll.
 */
function rolled(booted: OxideEnvTuple, live: OxideEnvTuple, liveMs: number): boolean {
  if (liveMs < Date.parse(booted.timestamp)) return false
  const fields = new Set([...Object.keys(booted), ...Object.keys(live)])
  return [...fields].some(
    (field) =>
      !REPUBLISHED.has(field) &&
      JSON.stringify(booted[field as keyof OxideEnvTuple]) !==
        JSON.stringify(live[field as keyof OxideEnvTuple]),
  )
}

/**
 * The page's deployment and token facts over `config`, read through `client`, and `primed`.
 * `liveProfilePortal` reads the portal the live profile pins now. Each read is kept for the page
 * unless its `stale` says otherwise, and its next read reads a failed one again. The tuple and the
 * table come off one manifest fetch, so they always come from one republish.
 */
export function createChainFacts(
  config: ChainFactsConfig,
  {
    query,
    client,
    liveProfilePortal,
  }: {
    query: QueryFactory
    client: () => PublicClient
    liveProfilePortal: () => Promise<string>
  },
  primed?: PrimedReads,
): ChainFacts {
  const { network } = config
  // After an invalidation each fetch revalidates with the host, so a host `max-age` cannot delay
  // a feature.
  let revalidate = false
  /** Each manifest document, one fetch shared by every read below. */
  const manifest = query<[string], unknown>("oxideManifest", {
    load: (manifestUrl, signal) =>
      within(
        fetchOxideManifest(manifestUrl, revalidate ? { cache: "no-cache" } : {}),
        "oxideManifest",
        { ms: ASSET_TUPLE_TIMEOUT_MS, signal },
      ),
    stale: MANIFEST_REUSE_MS,
  })
  const pinnedManifest = () => manifest(config.oxideProfile.manifestUrl)
  const pin = { ...config.oxideProfile, network }
  const deployment = query<[], PinnedOxideDeployment>("oxideDeployment", {
    load: async (signal) => {
      if (!revalidate && primed?.deployment) return primed.deployment
      const pinned = manifestDeployment(await pinnedManifest().read(signal), pin)
      if (network === Network.MAINNET) assertRelayContracts(pinned.deployment)
      return pinned
    },
  })()
  const tuple = query<[], OxideEnvTuple>("oxideTuple", {
    load: async (signal) => primed?.tuple ?? (await deployment.read(signal)).pinned.tuple,
  })()
  // The config service is not required: an unread profile leaves the manifest to answer.
  const outOfDate = query<[], boolean>("outOfDate", {
    load: async (signal) => {
      if (primed?.tuple) return false
      const portal = await bestEffort("config.unread", liveProfilePortal())
      if (portal !== undefined && lower(portal) !== lower(config.oxideProfile.portal)) return true
      const [booted, live] = await within(
        Promise.all([
          tuple.read(signal),
          loadOxideDeployment({ ...config.oxideProfile, network, cache: "no-cache" }),
        ]),
        "outOfDate",
        { ms: ASSET_TUPLE_TIMEOUT_MS, signal },
      )
      return rolled(booted, live.pinned.tuple, live.timestampMs)
    },
    poll: OUT_OF_DATE_POLL_MS,
    final: (outOfDate) => outOfDate,
  })()
  const table = query<[], OxideDeploymentTable>("deploymentTable", {
    load: async (signal) =>
      readDeploymentTable(client(), (await deployment.read(signal)).deployment),
    stale: DEPLOYMENT_TABLE_TTL_MS,
  })()
  const otherManifestSources = query<[], OxideEnvTuple[]>("otherManifestSources", {
    load: (signal) => {
      const pins = (config.sourceRollups ?? []).flatMap((rollup) =>
        rollup.manifestUrl === config.oxideProfile.manifestUrl
          ? []
          : rollup.pins.map((pin) => ({ ...pin, manifestUrl: rollup.manifestUrl })),
      )
      return Promise.all(
        pins.map(async (pin) =>
          manifestTuple(await manifest(pin.manifestUrl).read(signal), { ...pin, network }),
        ),
      )
    },
  })()
  // A list missing another manifest's bridges is read again on its next read.
  const partial = new WeakSet<OxideEnvTuple[]>()
  const listedBridges = query<[], OxideEnvTuple[]>("manifestBridges", {
    load: async (signal) => {
      const [listed, [others]] = await Promise.all([
        pinnedManifest().read(signal).then(manifestBridges),
        Promise.allSettled([otherManifestSources.read(signal)]),
      ])
      const list = [...listed, ...(others.status === "fulfilled" ? others.value : [])]
      if (others.status === "rejected") partial.add(list)
      return list
    },
    stale: 0,
    final: (list) => !partial.has(list),
  })()
  /** A refresh lists the bridges of a new fetch, so it finds one added since the last. */
  const bridges: QueryEntry<OxideEnvTuple[]> = {
    ...listedBridges,
    refresh: () => {
      pinnedManifest().refresh()
      listedBridges.refresh()
    },
  }
  const txAmountCap = query<[Address], bigint>("txAmountCap", {
    load: (portal) => portalContract(client(), portal).getTxAmountCap(),
    retry: PORTAL_READ_RETRY,
  })
  const tokenImmutables = query<[Address], OxideTokenImmutables>("tokenImmutables", {
    load: (portal) => readTokenImmutables(reads, client, portal),
    retry: PORTAL_READ_RETRY,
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
  const sipaDeploymentTable = query<[string], OxideDeploymentTable>("sipaDeploymentTable", {
    load: async (forwardingTable, signal) => {
      const { deployment: current, pinned } = await deployment.read(signal)
      if (current.forwardingTable?.toLowerCase() === lower(forwardingTable)) {
        return table.read(signal)
      }
      // An earlier table keys its rows by its own set's factories or intents.
      const { sipaGeneration: _, ...rest } = current
      const sipaGeneration = sipaGenerations(pinned.tuple).find(
        (generation) => lower(generation.forwardingTable ?? "") === lower(forwardingTable),
      )
      const pinnedPortals = new Set(current.bridges.map(({ portal }) => lower(portal)))
      const others = (await bridges.read(signal))
        .filter(({ portal }) => !pinnedPortals.has(lower(portal)))
        .map(bridgeOfTuple)
      return readDeploymentTable(client(), {
        ...rest,
        forwardingTable,
        ...(sipaGeneration ? { sipaGeneration } : {}),
        bridges: [...current.bridges, ...others],
      })
    },
    stale: 0,
  })

  const portalTuples = query<[string, string | undefined], OxideEnvTuple>("portalTuple", {
    load: async (portal, expectedGitSha, signal) =>
      manifestTuple(await pinnedManifest().read(signal), {
        portal,
        ...(expectedGitSha ? { expectedGitSha } : {}),
        network,
      }),
  })

  const reads: ChainFacts = {
    oxideTuple: tuple,
    outOfDate,
    oxideDeployment: deployment,
    /**
     * Fetches the manifest again, so a feature it gained, such as a migration executor, is read in
     * place. The tuple stays: the pinned bridge does not change when a feature is added, and a
     * repoint to another portal goes through the Reload prompt.
     */
    invalidateDeployment: () => {
      revalidate = true
      pinnedManifest().refresh()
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
      load: async (signal) => {
        const [listed, others] = await Promise.all([
          pinnedManifest()
            .read(signal)
            .then((doc) => manifestRetiredRollupSources(doc, pin)),
          otherManifestSources.read(signal),
        ])
        if (!others.length) return listed
        const pinned = await tuple.read(signal)
        return [...listed, ...others.filter((source) => isRetiredRollupSource(source, pinned))]
      },
    })(),
    /** Each other manifest's pinned entry for its version's portal: an earlier generation's. */
    otherManifestSources,
    manifestBridges: bridges,
    manifestDeployments: query<[], OxideDeployment[]>("manifestDeployments", {
      load: async (signal) =>
        oxideManifestDeployments(
          await pinnedManifest().read(signal),
          pinnedEntryPolicy({ network }),
        ),
    })(),
    portalTuple: (portal, expectedGitSha) => portalTuples(portal, expectedGitSha),
    tokenImmutables,
    tokenImmutablesOf,
    tokenMetadata: query<[Address], { symbol: string; decimals: number }>("tokenMetadata", {
      load: async (token) => {
        if (isNativeEth(token)) return { symbol: NATIVE_ETH.symbol, decimals: NATIVE_ETH.decimals }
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
        txAmountCap((await tuple.read(signal)).portal as Address).read(signal),
      retry: PORTAL_READ_RETRY,
    })(),
    portalDomain: query<[Address], PortalDomain>("portalDomain", {
      load: (portal) => portalContract(client(), portal).getPortalDomain(),
    }),
    bridgeOfToken: bridgeOf,
  }
  return reads
}
