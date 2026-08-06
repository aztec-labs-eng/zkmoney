import type { OxideEnvTuple } from "@obsidion/core/types"
import { loadOxideManifestTuple } from "@obsidion/front-core"
import type { WebWalletConfig } from "./env"

let cached: { key: string; tuple: Promise<OxideEnvTuple> } | undefined

/**
 * The oxide manifest tuple for the active profile, fetched once per profile —
 * `loadOxideManifestTuple` is a bare HTTP fetch, and the SIPA sync loop reads
 * the tuple every tick. A failed fetch is not sticky; the next call retries.
 */
export function getOxideTuple(config: WebWalletConfig): Promise<OxideEnvTuple> {
  const key = `${config.oxideProfile.manifestUrl}|${config.oxideProfile.version}`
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
  if (value === undefined || value === null) {
    throw new Error(`oxide manifest lacks ${String(field)}`)
  }
  return value
}
