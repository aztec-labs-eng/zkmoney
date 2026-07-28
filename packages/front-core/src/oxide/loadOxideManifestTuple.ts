import { Network } from "@obsidion/sdk"
import { extractOxideEnvTuple } from "@obsidion/core/oxide"
import { MAINNET_ENS_DOMAIN, MAINNET_ENTRY_POINT } from "@obsidion/core/constants"
import type { OxideEnvTuple } from "@obsidion/core/types"

export interface LoadOxideManifestOpts {
  /** The pinned manifest URL to fetch. */
  manifestUrl: string
  /** Manifest schema version to extract (e.g. "v4"). */
  version: string
  /** MAINNET applies the prod-schema gate + entryPoint/ensDomain overlay; other networks bare-extract. */
  network: Network
  /** Required on MAINNET: the manifest gitSha must match (fatal on mismatch). */
  expectedGitSha?: string
}

/**
 * Fetch + validate the pinned oxide manifest into its tuple — the ONE path every direct manifest
 * consumer (tag resolution, a1 onboarding, SIPA deposit/receive) shares, so the mainnet prod gate is
 * applied uniformly instead of each caller re-parsing leniently. On MAINNET the full prod schema is
 * required, the gitSha must match `expectedGitSha`, and `entryPoint`/`ensDomain` — which prod.json
 * leaves zero/empty by design — are overlaid with the app-supplied constants here so every consumer
 * reads the real values from this single seam. On testnet/sandbox it behaves as a bare extract.
 */
export async function loadOxideManifestTuple(opts: LoadOxideManifestOpts): Promise<OxideEnvTuple> {
  const response = await fetch(opts.manifestUrl)
  if (!response.ok) {
    throw new Error(`oxide manifest HTTP ${response.status} (${opts.manifestUrl})`)
  }
  const { tuple } = extractOxideEnvTuple(
    await response.json(),
    opts.version,
    opts.network === Network.MAINNET
      ? { requireProdSchema: true, expectedGitSha: opts.expectedGitSha }
      : undefined,
  )
  if (opts.network === Network.MAINNET) {
    return Object.freeze({ ...tuple, entryPoint: MAINNET_ENTRY_POINT, ensDomain: MAINNET_ENS_DOMAIN })
  }
  return tuple
}
