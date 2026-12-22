import { erc20Abi, type Address, type PublicClient } from "viem"
import { bestEffort } from "@obsidion/core/errors"
import type { Network } from "@obsidion/core/constants"
import type { OxideEnvProfile, OxideEnvTuple } from "@obsidion/core/types"
import {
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

export const ASSET_TUPLE_TIMEOUT_MS = 20_000

export const MANIFEST_REUSE_MS = 30_000

export const DEPLOYMENT_TABLE_TTL_MS = 30_000

export const OUT_OF_DATE_POLL_MS = 5 * 60_000

const PORTAL_READ_RETRY = { baseMs: 1_000, maxMs: 30_000 }

export interface ChainFactsConfig {
  network: Network
  oxideProfile: OxideEnvProfile
  sourceRollups?: readonly {
    manifestUrl: string
    pins: readonly { portal: string; expectedGitSha?: string }[]
  }[]
}

export interface PrimedReads {
  tuple: OxideEnvTuple
  deployment?: PinnedOxideDeployment
}

export interface ChainFacts {
  oxideTuple: QueryEntry<OxideEnvTuple>
  outOfDate: QueryEntry<boolean>
  oxideDeployment: QueryEntry<PinnedOxideDeployment>
  invalidateDeployment(): void
  feeTokenBridgeTuple: QueryEntry<OxideEnvTuple>
  deploymentTable: QueryEntry<OxideDeploymentTable>
  sipaDeploymentTable(forwardingTable: string): QueryEntry<OxideDeploymentTable>
  retiredRollupSources: QueryEntry<OxideEnvTuple[]>
  otherManifestSources: QueryEntry<OxideEnvTuple[]>
  manifestBridges: QueryEntry<OxideEnvTuple[]>
  manifestDeployments: QueryEntry<OxideDeployment[]>
  portalTuple(portal: string, expectedGitSha?: string): QueryEntry<OxideEnvTuple>
  tokenImmutables(portal: Address): QueryEntry<OxideTokenImmutables>
  tokenImmutablesOf(token: string): QueryEntry<OxideTokenImmutables>
  tokenMetadata(token: Address): QueryEntry<{ symbol: string; decimals: number }>
  txAmountCap(portal: Address): QueryEntry<bigint>
  currentTxAmountCap: QueryEntry<bigint>
  portalDomain(portal: Address): QueryEntry<PortalDomain>
  bridgeOfToken(token: string): QueryEntry<OxideEnvTuple>
}

const lower = (address: string) => address.toLowerCase()

const REPUBLISHED: ReadonlySet<string> = new Set<keyof OxideEnvTuple>([
  "timestamp",
  "gitSha",
  "features",
])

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
  let revalidate = false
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
    load: async (signal) =>
      !revalidate && primed?.deployment
        ? primed.deployment
        : manifestDeployment(await pinnedManifest().read(signal), pin),
  })()
  const tuple = query<[], OxideEnvTuple>("oxideTuple", {
    load: async (signal) => primed?.tuple ?? (await deployment.read(signal)).pinned.tuple,
  })()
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
    invalidateDeployment: () => {
      revalidate = true
      pinnedManifest().refresh()
      deployment.refresh()
    },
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
    sipaDeploymentTable,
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
