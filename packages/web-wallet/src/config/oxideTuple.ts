import { createPublicClient, type PublicClient } from "viem"
import type { OxideEnvTuple } from "@obsidion/core/types"
import {
  fetchSignupResolver,
  loadOxideManifestTuple,
  oxideEnvFromTuple,
  resolveOxideAccountFactory,
} from "@obsidion/front-core"
import { ContractService } from "@obsidion/sdk"
import { l1Transport, type WebWalletConfig } from "./env"

let cached: { key: string; tuple: Promise<OxideEnvTuple> } | undefined

const cacheKey = (config: WebWalletConfig) =>
  `${config.oxideProfile.manifestUrl}|${config.oxideProfile.version}`

/** Dev demo seam: satisfy the profile from a fixture so nothing dials the env registry. */
export function primeOxideTuple(config: WebWalletConfig, tuple: OxideEnvTuple): void {
  cached = { key: cacheKey(config), tuple: Promise.resolve(tuple) }
}

/**
 * The oxide manifest tuple for the active profile, fetched once per profile —
 * `loadOxideManifestTuple` is a bare HTTP fetch, and the SIPA sync loop reads
 * the tuple every tick. A failed fetch is not sticky; the next call retries.
 */
export function getOxideTuple(config: WebWalletConfig): Promise<OxideEnvTuple> {
  const key = cacheKey(config)
  if (cached?.key !== key) {
    const tuple = loadOxideManifestTuple({ ...config.oxideProfile, network: config.network })
    cached = { key, tuple }
    tuple.catch(() => {
      if (cached?.tuple === tuple) cached = undefined
    })
  }
  return cached.tuple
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
  const resolver = await fetchSignupResolver(publicClient, tuple, config.network)
  // On mainnet the factory is our self-deployed OxideAccountFactory read from the
  // published registry (prod.json's is zero); on testnet it stays the manifest's.
  const accountFactory = await resolveOxideAccountFactory({
    network: config.network,
    tuple,
    getRegistryL1Addresses: () => ContractService.getInstance().getRegistryL1Addresses(),
  })
  const env = oxideEnvFromTuple(tuple, {
    resolver,
    l1ChainId: config.l1ChainId,
    accountFactory,
  })
  return { tuple, env, publicClient }
}
