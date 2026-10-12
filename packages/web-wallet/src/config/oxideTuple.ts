import { createPublicClient, parseAbi, type Address, type Hex, type PublicClient } from "viem"
import { withTimeout } from "../lib/withTimeout"
import type { OxideEnvTuple } from "@obsidion/core/types"
import {
  isAllZeroHex,
  loadOxideManifestWithRetiredSources,
  type OxideManifestWithRetiredSources,
} from "@obsidion/core/oxide"
import {
  fetchSignupResolverOperator,
  loadOxideManifestTuple,
  oxideEnvFromTuple,
  resolveOxideAccountFactory,
} from "@obsidion/front-core"
import { l1Transport, type WebWalletConfig } from "./env"

const cacheKey = (config: WebWalletConfig) =>
  `${config.oxideProfile.manifestUrl}|${config.oxideProfile.portal}`

/** How long one manifest fetch may take before a later read fetches again. */
export const ASSET_TUPLE_TIMEOUT_MS = 20_000

/**
 * Shorter than {@link ASSET_TUPLE_TIMEOUT_MS}: `loadOxideGenerations` awaits this fetch alongside
 * the current-rollup catalog it actually needs, so a stall here must not hold up sign-in as long
 * as a required fetch is allowed to.
 */
export const RETIRED_ROLLUP_TIMEOUT_MS = 5_000

/**
 * The profile's manifest, fetched once per profile and read by both `getOxideTuple` and
 * `getRetiredRollupSources`, so the tuple and its retired siblings come from one snapshot of the
 * deployments list. Bounded by {@link ASSET_TUPLE_TIMEOUT_MS} and dropped on rejection, so a
 * stalled fetch is never reused. A retired-sources failure drops it too, so the next retired read
 * fetches again; that read may see a newer manifest than the cached tuple, but admission still
 * checks each sibling's name portal against the tuple's registry on chain.
 */
let manifestCached: { key: string; manifest: Promise<OxideManifestWithRetiredSources> } | undefined

function loadManifest(config: WebWalletConfig) {
  const key = cacheKey(config)
  if (manifestCached?.key !== key) {
    const manifest = withTimeout(
      loadOxideManifestWithRetiredSources({ ...config.oxideProfile, network: config.network }),
      ASSET_TUPLE_TIMEOUT_MS,
    )
    manifestCached = { key, manifest }
    manifest.catch(() => {
      if (manifestCached?.manifest === manifest) manifestCached = undefined
    })
  }
  return manifestCached.manifest
}

let tupleCached: { key: string; tuple: Promise<OxideEnvTuple> } | undefined

/** Dev demo seam: satisfy the profile from a fixture so nothing dials the env registry. */
export function primeOxideTuple(config: WebWalletConfig, tuple: OxideEnvTuple): void {
  const key = cacheKey(config)
  manifestCached = { key, manifest: Promise.resolve({ tuple, retired: { ok: true, sources: [] } }) }
  tupleCached = { key, tuple: Promise.resolve(tuple) }
}

/**
 * The oxide manifest tuple for the active profile — the SIPA sync loop reads it every tick, so
 * the registry-controller enrichment below is cached, not re-read on every call.
 */
export function getOxideTuple(config: WebWalletConfig): Promise<OxideEnvTuple> {
  const key = cacheKey(config)
  if (tupleCached?.key !== key) {
    const tuple = loadManifest(config).then(({ tuple: loaded }) =>
      withRegistryController(config, loaded),
    )
    tupleCached = { key, tuple }
    tuple.catch(() => {
      if (tupleCached?.tuple === tuple) tupleCached = undefined
    })
  }
  return tupleCached.tuple
}

/** Keyed by the manifest promise it was read from, so it never outlives that manifest. */
let retiredCached:
  | { manifest: Promise<OxideManifestWithRetiredSources>; deployments: Promise<OxideEnvTuple[]> }
  | undefined

const portalTuples = new Map<string, Promise<OxideEnvTuple>>()

/**
 * The pinned deployment's retired-rollup siblings — other current deployments sharing its L1
 * chain and name registry, which is what sign-in admission needs to accept a passkey still bound
 * to a rollup this profile has since cut over from. Shares {@link getOxideTuple}'s manifest fetch
 * (see {@link loadManifest}), bounded by its own, shorter {@link RETIRED_ROLLUP_TIMEOUT_MS}: this
 * read is best-effort from `loadOxideGenerations`'s side, and must not hold up sign-in as long as
 * the shared fetch is allowed to run.
 */
export async function getRetiredRollupSources(config: WebWalletConfig): Promise<OxideEnvTuple[]> {
  const manifest = loadManifest(config)
  if (retiredCached?.manifest !== manifest) {
    const deployments = withTimeout(
      manifest.then(({ retired }) => {
        if (retired.ok) return retired.sources
        if (manifestCached?.manifest === manifest) manifestCached = undefined
        throw retired.error
      }),
      RETIRED_ROLLUP_TIMEOUT_MS,
    )
    retiredCached = { manifest, deployments }
    deployments.catch(() => {
      if (retiredCached?.deployments === deployments) retiredCached = undefined
    })
  }
  return retiredCached.deployments
}

/**
 * The manifest tuple of `portal` in the profile's manifest, fetched once per manifest and portal.
 * A failed or stalled fetch is not sticky: it rejects after {@link ASSET_TUPLE_TIMEOUT_MS} and the
 * next read fetches again.
 */
export function getPortalTuple(
  config: WebWalletConfig,
  portal: string,
  expectedGitSha?: string,
): Promise<OxideEnvTuple> {
  const key = `${config.oxideProfile.manifestUrl}|${portal.toLowerCase()}`
  let tuple = portalTuples.get(key)
  if (!tuple) {
    const made = withTimeout(
      loadOxideManifestTuple({
        manifestUrl: config.oxideProfile.manifestUrl,
        portal,
        ...(expectedGitSha ? { expectedGitSha } : {}),
        network: config.network,
      }),
      ASSET_TUPLE_TIMEOUT_MS,
    )
    portalTuples.set(key, made)
    made.catch(() => {
      if (portalTuples.get(key) === made) portalTuples.delete(key)
    })
    tuple = made
  }
  return tuple
}

/** The manifest tuple of the profile asset `symbol`; undefined where the profile lists no such asset. */
export function getAssetTuple(
  config: WebWalletConfig,
  symbol: string,
): Promise<OxideEnvTuple> | undefined {
  const asset = config.assets.find((candidate) => candidate.symbol === symbol)
  return asset && getPortalTuple(config, asset.portal, asset.expectedGitSha)
}

// TEMPORARY — remove once oxide's manifest carries registrationController. It is the one contract
// the NameRegistry points at that the manifest schema does not publish, so the registration
// schedule has nowhere else to look. The manifest value wins when present; a zero or failed read
// leaves the tuple as loaded.
const REGISTRY_CONTROLLER_ABI = parseAbi([
  "function registrationController() view returns (address)",
])

async function withRegistryController(
  config: WebWalletConfig,
  tuple: OxideEnvTuple,
): Promise<OxideEnvTuple> {
  if (
    (tuple.registrationController && !isAllZeroHex(tuple.registrationController)) ||
    !tuple.registry
  ) {
    return tuple
  }
  try {
    const controller = await l1PublicClient(config).readContract({
      address: tuple.registry as Address,
      abi: REGISTRY_CONTROLLER_ABI,
      functionName: "registrationController",
    })
    return isAllZeroHex(controller) ? tuple : { ...tuple, registrationController: controller }
  } catch (err) {
    console.warn(
      "registrationController read from the name registry failed; manifest tuple used as is",
      err,
    )
    return tuple
  }
}

/**
 * Read a manifest field a rail cannot run without — a thin manifest fails
 * here, naming the field, instead of as a TypeError deep in the flow.
 */
export function requireTupleField<K extends keyof OxideEnvTuple>(
  tuple: OxideEnvTuple,
  field: K,
): NonNullable<OxideEnvTuple[K]> {
  const value = tuple[field]
  if (value === undefined || value === null || (typeof value === "string" && !value.trim())) {
    throw new Error(`oxide manifest lacks ${String(field)}`)
  }
  return value
}

/** One L1 public client over the configured chain + RPC. */
export function l1PublicClient(config: WebWalletConfig): PublicClient {
  return createPublicClient({
    chain: config.l1Chain,
    transport: l1Transport(config),
  }) as PublicClient
}

/**
 * The L2 address a registration asks oxide's NamePortal to report the claimed name to: this
 * deployment's ClaimFPC, whose registration rail consumes that message. It is committed into the
 * registration intent, so it is also part of the derived SIPA address — every path that re-derives
 * one (claim, sweep, seed, resume) reads it from here so they all reproduce the same address.
 *
 * A registration that named nobody would succeed and emit no message, leaving the rail permanently
 * closed to the account with nothing to show why, so an absent address fails the claim instead.
 */
function namePortalRecipient(config: WebWalletConfig): Hex {
  if (!config.claimFpcAddress) {
    throw new Error(
      "the config profile carries no claimFpc address — a registration would name no recipient " +
        "for the name message, and the sponsored rail would never admit this account",
    )
  }
  return config.claimFpcAddress as Hex
}

/**
 * The resolved oxide env plus the L1 client it was read through — the preamble
 * every onboarding rail (claim, detection, recovery) builds.
 */
export async function oxideEnvFor(config: WebWalletConfig): Promise<{
  tuple: OxideEnvTuple
  env: ReturnType<typeof oxideEnvFromTuple>
  publicClient: PublicClient
}> {
  const tuple = await getOxideTuple(config)
  const publicClient = l1PublicClient(config)
  const resolverOperator = await fetchSignupResolverOperator(publicClient, tuple, config.network)
  const accountFactory = resolveOxideAccountFactory({ tuple })
  const env = oxideEnvFromTuple(tuple, {
    resolverOperator,
    l1ChainId: config.l1ChainId,
    accountFactory,
    namePortalRecipient: namePortalRecipient(config),
  })
  return { tuple, env, publicClient }
}
