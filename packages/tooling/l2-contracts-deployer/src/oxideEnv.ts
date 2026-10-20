/**
 * The oxide env tuple for a deploy target, sdk-free so deploy tooling can load it without the
 * @obsidion/sdk build. `deployContracts` runs ContractService with the
 * oxide overlay deliberately disabled (the run's own deployments are its source of truth), so the
 * manifest is loaded here rather than through `getOxideClient()`. Every network takes the
 * `OXIDE_MANIFEST_URL`/`OXIDE_PORTAL` pair from its caller — a URL, or a local path for a manifest
 * the sandbox wrote — and there is no baked per-network pointer to fall back to.
 *
 * The source is returned alongside the tuple: the deployment manifest pins the entry this read
 * resolved. The pin must be its deployment's fee-token bridge, where names register and ClaimFPC's
 * rails point.
 */
import { readFileSync } from "node:fs"
import type { Network } from "@obsidion/core/constants"
import { extractPinnedOxideEnvTuple, oxideManifestEntries } from "@obsidion/core/oxide"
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
  const manifest = await readManifest(manifestUrl)
  const { tuple } = extractPinnedOxideEnvTuple(manifest, { portal })
  const feeBridge = feeTokenBridge(manifest, tuple)
  if (feeBridge) {
    throw new Error(
      `OXIDE_PORTAL ${tuple.portal} is not the fee-token bridge of deployment ${tuple.version}; pin ${feeBridge}`,
    )
  }
  return { tuple, manifestUrl }
}

/** Another bridge of the pinned deployment that holds its fee token, when the pinned one does not. */
function feeTokenBridge(manifest: unknown, pinned: OxideEnvTuple): string | undefined {
  const feeToken = pinned.feeToken?.toLowerCase()
  if (!feeToken || pinned.token.toLowerCase() === feeToken) return undefined
  const bridge = oxideManifestEntries(manifest).find(
    (entry) => entry.label === pinned.version && String(entry.token).toLowerCase() === feeToken,
  )
  return typeof bridge?.portal === "string" ? bridge.portal : undefined
}

async function readManifest(pointer: string): Promise<unknown> {
  if (!/^https?:\/\//.test(pointer)) return JSON.parse(readFileSync(pointer, "utf8"))
  const response = await fetch(pointer)
  if (!response.ok) throw new Error(`oxide manifest HTTP ${response.status} (${pointer})`)
  return response.json()
}
