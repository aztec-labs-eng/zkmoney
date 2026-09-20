import { OxideManifestValidationError } from "@obsidion/core/oxide"
import type { OxideEnvTuple } from "@obsidion/core/types"
import { loadOxideManifestTuple, type LoadOxideManifestOpts } from "@obsidion/oxide-manifest"

export type { LoadOxideManifestOpts } from "@obsidion/oxide-manifest"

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
  const tuple = await loadOxideManifestTuple(opts)

  return {
    tuple,
    chainId: requireChainId(tuple),
  }
}
