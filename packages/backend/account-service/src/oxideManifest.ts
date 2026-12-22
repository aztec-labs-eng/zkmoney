import {
  loadOxideManifestTuple,
  OxideManifestValidationError,
  type LoadOxideManifestOpts,
} from "@obsidion/core/oxide"
import type { OxideEnvTuple } from "@obsidion/core/types"

export type { LoadOxideManifestOpts } from "@obsidion/core/oxide"

export interface LoadedOxideManifest {
  tuple: OxideEnvTuple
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
