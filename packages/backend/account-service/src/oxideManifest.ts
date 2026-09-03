/**
 * Fetch + validate the pinned oxide manifest, backend-side.
 * A deliberate near-duplicate of front-core's `loadOxideManifestTuple`: this service cannot import
 * front-core without pulling `@aztec/*` runtime weight, and core must stay free of network I/O. The
 * two are held together by a parity test over a shared fixture rather than by a shared module.
 */

import { MAINNET_ENS_DOMAIN, MAINNET_ENTRY_POINT, Network } from "@obsidion/core/constants"
import { extractPinnedOxideEnvTuple, OxideManifestValidationError } from "@obsidion/core/oxide"
import type { OxideEnvTuple } from "@obsidion/core/types"

export interface LoadOxideManifestOpts {
  manifestUrl: string
  portal: string
  network: Network
  /** Enforced on MAINNET only, where a mismatch is fatal. */
  expectedGitSha?: string
  fetchImpl?: typeof fetch
}

export interface LoadedOxideManifest {
  tuple: OxideEnvTuple
  /**
   * The entry's chain id, normalized. Oxide publishes it as a decimal STRING while the config
   * profile carries a number, so the two are only comparable once both are bigint — a raw `!==`
   * between them can never be equal, and a loose compare would accept malformed input.
   */
  chainId: bigint
}

function requireChainId(tuple: OxideEnvTuple): bigint {
  if (!tuple.chainId) throw new OxideManifestValidationError("oxide manifest: entry has no chainId")
  return BigInt(tuple.chainId)
}

export async function loadOxideManifest(opts: LoadOxideManifestOpts): Promise<LoadedOxideManifest> {
  const response = await (opts.fetchImpl ?? fetch)(opts.manifestUrl)
  if (!response.ok) {
    throw new Error(`oxide manifest HTTP ${response.status} (${opts.manifestUrl})`)
  }
  const manifest = await response.json()

  const isMainnet = opts.network === Network.MAINNET
  const { tuple } = extractPinnedOxideEnvTuple(
    manifest,
    { portal: opts.portal },
    isMainnet ? { requireProdSchema: true, expectedGitSha: opts.expectedGitSha } : undefined,
  )

  return {
    // prod.json leaves entryPoint/ensDomain zero by design; the app supplies the real values.
    tuple: isMainnet
      ? Object.freeze({ ...tuple, entryPoint: MAINNET_ENTRY_POINT, ensDomain: MAINNET_ENS_DOMAIN })
      : tuple,
    chainId: requireChainId(tuple),
  }
}
