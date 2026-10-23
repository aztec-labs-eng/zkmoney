/**
 * The oxide env tuple for a deploy target, sdk-free so deploy tooling can load it without the
 * @obsidion/sdk build. `deployContracts` runs ContractService with the
 * oxide overlay deliberately disabled (the run's own deployments are its source of truth), so the
 * manifest is loaded here rather than through `getOxideClient()`. Every network takes the
 * `OXIDE_MANIFEST_URL`/`OXIDE_PORTAL` pair from its caller — a URL, or a local path for a manifest
 * the sandbox wrote — and there is no baked per-network pointer to fall back to.
 *
 * The source is returned alongside the tuple: the deployment manifest pins the entry this read
 * resolved.
 */
import { readFileSync } from "node:fs"
import type { Network } from "@obsidion/core/constants"
import { extractPinnedOxideEnvTuple } from "@obsidion/core/oxide"
import type { OxideEnvTuple } from "@obsidion/core/types"

export interface OxideTupleForDeploy {
  tuple: OxideEnvTuple
  /** Where the manifest was read from. */
  manifestUrl: string
}

export async function loadOxideTupleForDeploy(network: Network): Promise<OxideTupleForDeploy> {
  const manifestUrl = process.env.OXIDE_MANIFEST_URL
  const portal = process.env.OXIDE_PORTAL
  if (!manifestUrl || !portal) {
    throw new Error(
      `no oxide manifest pointer for network "${network}" — set OXIDE_MANIFEST_URL and OXIDE_PORTAL`,
    )
  }
  const { tuple } = extractPinnedOxideEnvTuple(await readManifest(manifestUrl), { portal })
  if (process.env.OXIDE_EXPECTED_GIT_SHA && tuple.gitSha !== process.env.OXIDE_EXPECTED_GIT_SHA) {
    throw new Error("Oxide binding source pin does not match the selected release")
  }
  if (
    process.env.DEPLOY_ROLLUP_VERSION &&
    tuple.rollupVersion !== process.env.DEPLOY_ROLLUP_VERSION
  ) {
    throw new Error("Oxide binding is on another rollup")
  }
  if (
    process.env.OXIDE_EXPECTED_NAME_REGISTRY &&
    tuple.registry?.toLowerCase() !== process.env.OXIDE_EXPECTED_NAME_REGISTRY.toLowerCase()
  ) {
    throw new Error("Oxide binding belongs to another installation's NameRegistry")
  }
  return { tuple, manifestUrl }
}

async function readManifest(pointer: string): Promise<unknown> {
  if (!/^https?:\/\//.test(pointer)) return JSON.parse(readFileSync(pointer, "utf8"))
  const response = await fetch(pointer)
  if (!response.ok) throw new Error(`oxide manifest HTTP ${response.status} (${pointer})`)
  return response.json()
}
