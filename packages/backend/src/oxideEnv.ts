/**
 * The oxide env tuple for a deploy target, sdk-free so deploy tooling can load it without the
 * @obsidion/sdk build. `deployContracts` runs ContractService with the
 * oxide overlay deliberately disabled (the run's own deployments are its source of truth), so the
 * manifest is loaded here rather than through `getOxideClient()`. Sandbox reads the file
 * `deploySandboxOxide.ts` just wrote; other networks take the `OXIDE_MANIFEST_URL`/`OXIDE_PORTAL`
 * pair, which the caller supplies — there is no baked per-network pointer to fall back to.
 *
 * The source is returned alongside the tuple: the deployment manifest pins the entry this read
 * resolved.
 */
import { readFileSync } from "fs"
import { OXIDE_SANDBOX_VERSION_KEY, Network } from "@obsidion/core/constants"
import { extractPinnedOxideEnvTuple } from "@obsidion/core/oxide"
import type { OxideEnvTuple } from "@obsidion/core/types"
import { sandboxTuple } from "../scripts/sandboxV4.js"

export interface OxideTupleForDeploy {
  tuple: OxideEnvTuple
  /** Where the manifest was read from. */
  manifestUrl: string
}

export async function loadOxideTupleForDeploy(
  network: Network,
  sandboxManifestPath: string,
): Promise<OxideTupleForDeploy> {
  const override = process.env.OXIDE_MANIFEST_URL
  if (network === Network.SANDBOX && !override) {
    const manifest = JSON.parse(readFileSync(sandboxManifestPath, "utf8"))
    const version = process.env.OXIDE_SANDBOX_VERSION || OXIDE_SANDBOX_VERSION_KEY
    const tuple = sandboxTuple(manifest, version)
    return { tuple, manifestUrl: sandboxManifestPath }
  }

  const manifestUrl = override
  const portal = process.env.OXIDE_PORTAL
  if (!manifestUrl || !portal) {
    throw new Error(
      `no oxide manifest pointer for network "${network}" — set OXIDE_MANIFEST_URL and OXIDE_PORTAL`,
    )
  }
  const response = await fetch(manifestUrl)
  if (!response.ok) throw new Error(`oxide manifest HTTP ${response.status} (${manifestUrl})`)
  const { tuple } = extractPinnedOxideEnvTuple(await response.json(), { portal })
  return { tuple, manifestUrl }
}
