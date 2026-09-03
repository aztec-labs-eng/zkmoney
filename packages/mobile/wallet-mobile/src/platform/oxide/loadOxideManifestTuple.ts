import { loadOxideManifestTuple as load } from "@obsidion/front-core"
import type { OxideEnvTuple } from "@obsidion/core/types"

import { getOxideEnvProfile, NETWORK } from "../../config"

/** Binds the resolved manifest pointer to front-core's shared loader (mainnet gate + overlay). */
export function loadOxideManifestTuple(): Promise<OxideEnvTuple> {
  const oxide = getOxideEnvProfile()
  return load({
    manifestUrl: oxide.manifestUrl,
    version: oxide.version,
    portal: oxide.portal,
    network: NETWORK,
    expectedGitSha: oxide.expectedGitSha,
  })
}
