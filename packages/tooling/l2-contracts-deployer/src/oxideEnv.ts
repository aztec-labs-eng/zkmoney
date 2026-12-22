import { readFileSync } from "node:fs"
import type { Network } from "@obsidion/core/constants"
import { feeTokenBridge, pinnedOxideDeployment } from "@obsidion/core/oxide"
import type { OxideEnvTuple } from "@obsidion/core/types"

export interface OxideTupleForDeploy {
  tuple: OxideEnvTuple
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
  const { deployment, pinned } = pinnedOxideDeployment(await readManifest(manifestUrl), { portal })
  const feeBridge = feeTokenBridge(deployment)
  if (feeBridge && feeBridge.portal.toLowerCase() !== pinned.portal.toLowerCase()) {
    throw new Error(
      `OXIDE_PORTAL ${pinned.portal} is not the fee-token bridge of deployment ${deployment.label}; pin ${feeBridge.portal}`,
    )
  }
  return { tuple: pinned.tuple, manifestUrl }
}

async function readManifest(pointer: string): Promise<unknown> {
  if (!/^https?:\/\//.test(pointer)) return JSON.parse(readFileSync(pointer, "utf8"))
  const response = await fetch(pointer)
  if (!response.ok) throw new Error(`oxide manifest HTTP ${response.status} (${pointer})`)
  return response.json()
}
