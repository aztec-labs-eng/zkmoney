import { Network } from "@obsidion/sdk"
import { extractOxideEnvTuple } from "@obsidion/core/oxide"
import { MAINNET_ENS_DOMAIN, MAINNET_ENTRY_POINT } from "@obsidion/core/constants"
import type { OxideEnvTuple } from "@obsidion/core/types"

import { NETWORK, OXIDE_ENV_OVERRIDE } from "../../config"

/**
 * Fetch + validate the pinned oxide manifest into its tuple — the ONE path every
 * direct manifest consumer (tag resolution, a1 onboarding, SIPA deposit/receive,
 * legacy reset, the migration's SIPA-recipient resolve + record update) shares,
 * so the mainnet prod gate is applied uniformly instead of each hook re-parsing
 * leniently. On `Network.MAINNET` the full prod schema is
 * required and the manifest gitSha must match the pinned `expectedGitSha`
 * (fatal), and `entryPoint`/`ensDomain` — which prod.json leaves zero/empty by
 * design — are overlaid with the app-supplied constants HERE so every consumer
 * reads the real values from this single seam. On testnet/sandbox it behaves
 * exactly as a bare extract (no opts, no overlay), so those paths are unchanged.
 * The boot-path OxideEnvRegistryClient applies the same gate, so a globally-wrong
 * mainnet manifest bricks at boot before any of these consumers run.
 */
export async function loadOxideManifestTuple(): Promise<OxideEnvTuple> {
  const response = await fetch(OXIDE_ENV_OVERRIDE.manifestUrl)
  if (!response.ok) {
    throw new Error(`oxide manifest HTTP ${response.status} (${OXIDE_ENV_OVERRIDE.manifestUrl})`)
  }
  const { tuple } = extractOxideEnvTuple(
    await response.json(),
    OXIDE_ENV_OVERRIDE.version,
    NETWORK === Network.MAINNET
      ? { requireProdSchema: true, expectedGitSha: OXIDE_ENV_OVERRIDE.expectedGitSha }
      : undefined,
  )
  if (NETWORK === Network.MAINNET) {
    return Object.freeze({ ...tuple, entryPoint: MAINNET_ENTRY_POINT, ensDomain: MAINNET_ENS_DOMAIN })
  }
  return tuple
}
