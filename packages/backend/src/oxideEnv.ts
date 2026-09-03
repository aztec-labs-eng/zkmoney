/**
 * The oxide env tuple for a deploy target, sdk-free so deploy tooling can load it without the
 * @obsidion/sdk build. `deployContracts` runs ContractService with the
 * oxide overlay deliberately disabled (the run's own deployments are its source of truth), so the
 * manifest is loaded here rather than through `getOxideClient()`. Sandbox reads the file
 * `deploySandboxOxide.ts` just wrote; other networks take the `OXIDE_MANIFEST_URL`/`OXIDE_VERSION`
 * pair, which the caller supplies — there is no baked per-network pointer to fall back to.
 *
 * The source is returned alongside the tuple: the deployment manifest pins the entry this read
 * resolved, and `versions.<stack>.current` moves under it.
 */
import { readFileSync } from "fs"
import { OXIDE_SANDBOX_VERSION_KEY, Network } from "@obsidion/core/constants"
import { extractOxideEnvTuple, extractPinnedOxideEnvTuple } from "@obsidion/core/oxide"
import type { OxideEnvTuple } from "@obsidion/core/types"

export interface OxideTupleForDeploy {
  tuple: OxideEnvTuple
  /** Where the manifest was read from. */
  manifestUrl: string
  /** The pinned entry's stack label (`tuple.version`). */
  stack: string
  portal: string
}

export async function loadOxideTupleForDeploy(
  network: Network,
  sandboxManifestPath: string,
): Promise<OxideTupleForDeploy> {
  const override = process.env.OXIDE_MANIFEST_URL
  if (network === Network.SANDBOX && !override) {
    const manifest = JSON.parse(readFileSync(sandboxManifestPath, "utf8"))
    const stack = process.env.OXIDE_SANDBOX_VERSION || OXIDE_SANDBOX_VERSION_KEY
    const { tuple } = extractOxideEnvTuple(manifest, stack)
    return { tuple, manifestUrl: sandboxManifestPath, stack: tuple.version, portal: tuple.portal }
  }

  const manifestUrl = override
  const portal = process.env.OXIDE_PORTAL || undefined
  const stack = process.env.OXIDE_VERSION
  if (!manifestUrl || (!stack && !portal)) {
    throw new Error(
      `no oxide manifest pointer for network "${network}" — set OXIDE_MANIFEST_URL and ` +
        "OXIDE_PORTAL (v4) or OXIDE_VERSION (v3)",
    )
  }
  const response = await fetch(manifestUrl)
  if (!response.ok) throw new Error(`oxide manifest HTTP ${response.status} (${manifestUrl})`)
  const { tuple } = extractPinnedOxideEnvTuple(await response.json(), {
    version: stack ?? "",
    portal,
  })
  return { tuple, manifestUrl, stack: tuple.version, portal: tuple.portal }
}
