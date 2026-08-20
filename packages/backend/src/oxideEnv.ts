/**
 * The oxide env tuple for a deploy target, sdk-free so registry tooling can load it without a
 * @obsidion/sdk build. `deployContracts` runs ContractService with the oxide overlay deliberately
 * disabled (the local registry file is its source of truth), so the manifest is loaded here rather
 * than through `getOxideClient()`. Sandbox reads the file `deploySandboxOxide.ts` just wrote; other
 * networks fetch the shipped profile.
 *
 * The source is returned alongside the tuple: the deployment manifest pins the entry this read
 * resolved, and `versions.<stack>.current` moves under it.
 */
import { readFileSync } from "fs"
import { OXIDE_ENV_PROFILES, OXIDE_SANDBOX_VERSION_KEY, Network } from "@obsidion/core/constants"
import { extractOxideEnvTuple } from "@obsidion/core/oxide"
import type { OxideEnvTuple } from "@obsidion/core/types"

export interface OxideTupleForDeploy {
  tuple: OxideEnvTuple
  /** Where the manifest was read from. */
  manifestUrl: string
  /** The lookup key — `tuple.version` echoes the entry it found, not the key asked for. */
  stack: string
}

export async function loadOxideTupleForDeploy(
  network: Network,
  sandboxManifestPath: string,
): Promise<OxideTupleForDeploy> {
  const override = process.env.OXIDE_MANIFEST_URL
  if (network === Network.SANDBOX && !override) {
    const manifest = JSON.parse(readFileSync(sandboxManifestPath, "utf8"))
    const stack = process.env.OXIDE_SANDBOX_VERSION || OXIDE_SANDBOX_VERSION_KEY
    return {
      tuple: extractOxideEnvTuple(manifest, stack).tuple,
      manifestUrl: sandboxManifestPath,
      stack,
    }
  }

  const profile = OXIDE_ENV_PROFILES[network]
  const manifestUrl = override ?? profile?.manifestUrl
  const stack = process.env.OXIDE_VERSION ?? profile?.version
  if (!manifestUrl || !stack) {
    throw new Error(
      `no oxide manifest profile for network "${network}" — set OXIDE_MANIFEST_URL and OXIDE_VERSION`,
    )
  }
  const response = await fetch(manifestUrl)
  if (!response.ok) throw new Error(`oxide manifest HTTP ${response.status} (${manifestUrl})`)
  return { tuple: extractOxideEnvTuple(await response.json(), stack).tuple, manifestUrl, stack }
}
