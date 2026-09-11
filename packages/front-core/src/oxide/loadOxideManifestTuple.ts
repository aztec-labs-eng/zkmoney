// `Network` comes from core, not sdk: sdk only re-exports core's enum, and taking it from there
// would drag the sdk build into anything importing this seam.
import { MAINNET_ENS_DOMAIN, MAINNET_ENTRY_POINT, Network } from "@obsidion/core/constants"
import {
  extractPinnedOxideEnvTuple,
  migrationSources,
  pinnedEntryPolicy,
} from "@obsidion/core/oxide"
import type { OxideEnvTuple } from "@obsidion/core/types"

export interface LoadOxideManifestOpts {
  /** The pinned manifest URL to fetch. */
  manifestUrl: string
  portal: string
  /** MAINNET applies the prod-schema gate + entryPoint/ensDomain overlay; other networks bare-extract. */
  network: Network
  /** Required on MAINNET: the manifest gitSha must match (fatal on mismatch). */
  expectedGitSha?: string
  /** Injectable for tests; defaults to global fetch. */
  fetchImpl?: typeof fetch
}

/**
 * Fetch + validate the pinned oxide manifest into its tuple — the ONE path every direct manifest
 * consumer (tag resolution, a1 onboarding, SIPA deposit/receive) shares, so the mainnet prod gate is
 * applied uniformly instead of each caller re-parsing leniently. On MAINNET the full prod schema is
 * required, the gitSha must match `expectedGitSha`, and `entryPoint`/`ensDomain` — which the
 * prod.v4.json entry leaves zero/empty by design — are overlaid with the app-supplied constants here so every consumer
 * reads the real values from this single seam. On testnet/sandbox it behaves as a bare extract.
 */
export async function loadOxideManifestTuple(opts: LoadOxideManifestOpts): Promise<OxideEnvTuple> {
  const manifest = await fetchManifest(opts)
  const { tuple } = extractPinnedOxideEnvTuple(manifest, opts, pinnedEntryPolicy(opts))
  return overlayMainnet(tuple, opts)
}

/**
 * Every generation on the pinned rollup, the pinned one first. A SIPA address commits to its
 * generation's pool, so anything that must REPRODUCE an address — recovery reconstructing an
 * undeployed deposit, residual discovery — needs all of them: a generation roll keeps the rollup
 * version and changes the pool, and a deposit taken before the roll derives under the old one.
 * Consumers that only need the live deployment take {@link loadOxideManifestTuple} instead.
 */
export async function loadOxideManifestGenerations(
  opts: LoadOxideManifestOpts,
): Promise<OxideEnvTuple[]> {
  const manifest = await fetchManifest(opts)
  const { tuple } = extractPinnedOxideEnvTuple(manifest, opts, pinnedEntryPolicy(opts))
  return [tuple, ...migrationSources(manifest, tuple)].map((t) => overlayMainnet(t, opts))
}

async function fetchManifest(opts: LoadOxideManifestOpts): Promise<unknown> {
  const response = await (opts.fetchImpl ?? fetch)(opts.manifestUrl)
  if (!response.ok) {
    throw new Error(`oxide manifest HTTP ${response.status} (${opts.manifestUrl})`)
  }
  return await response.json()
}

function overlayMainnet(tuple: OxideEnvTuple, opts: LoadOxideManifestOpts): OxideEnvTuple {
  if (opts.network !== Network.MAINNET) return tuple
  return Object.freeze({ ...tuple, entryPoint: MAINNET_ENTRY_POINT, ensDomain: MAINNET_ENS_DOMAIN })
}
