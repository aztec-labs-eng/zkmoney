// Platform-neutral Oxide deployment-manifest acquisition. Validation and extraction remain in
// core; this leaf owns the network I/O and mainnet overlay shared by browser and backend consumers.
import { MAINNET_ENS_DOMAIN, MAINNET_ENTRY_POINT, Network } from "@obsidion/core/constants"
import { extractPinnedOxideEnvTuple, pinnedEntryPolicy } from "@obsidion/core/oxide"
import type { OxideEnvTuple } from "@obsidion/core/types"

export interface LoadOxideManifestOpts {
  /** The pinned manifest URL to fetch. */
  manifestUrl: string
  portal: string
  /** MAINNET applies the prod-schema gate + entryPoint/ensDomain overlay; other networks bare-extract. */
  network: Network
  /** Required on MAINNET: the manifest gitSha must match (fatal on mismatch). */
  expectedGitSha?: string
  /** Injectable fetch implementation; defaults to global fetch. */
  fetchImpl?: typeof fetch
}

/** Fetch and validate a pinned Oxide manifest into the tuple every direct consumer shares. */
export async function loadOxideManifestTuple(opts: LoadOxideManifestOpts): Promise<OxideEnvTuple> {
  const response = await (opts.fetchImpl ?? fetch)(opts.manifestUrl)
  if (!response.ok) {
    throw new Error(`oxide manifest HTTP ${response.status} (${opts.manifestUrl})`)
  }
  const { tuple } = extractPinnedOxideEnvTuple(await response.json(), opts, pinnedEntryPolicy(opts))
  if (opts.network === Network.MAINNET) {
    return Object.freeze({
      ...tuple,
      entryPoint: MAINNET_ENTRY_POINT,
      ensDomain: MAINNET_ENS_DOMAIN,
    })
  }
  return tuple
}
