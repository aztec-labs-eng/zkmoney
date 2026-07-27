import { loadOxideManifestTuple as load } from "@obsidion/front-core"
import type { OxideEnvTuple } from "@obsidion/core/types"

import { NETWORK, OXIDE_ENV_OVERRIDE } from "../../config"

/** Binds the app's pinned-manifest config to front-core's shared loader (mainnet gate + overlay). */
export function loadOxideManifestTuple(): Promise<OxideEnvTuple> {
  return load({
    manifestUrl: OXIDE_ENV_OVERRIDE.manifestUrl,
    version: OXIDE_ENV_OVERRIDE.version,
    network: NETWORK,
    expectedGitSha: OXIDE_ENV_OVERRIDE.expectedGitSha,
  })
}
