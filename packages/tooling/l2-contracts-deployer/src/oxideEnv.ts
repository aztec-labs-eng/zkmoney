/**
 * The oxide env tuple for a deploy target, sdk-free so deploy tooling can load it without the
 * @obsidion/sdk build. `deployContracts` runs ContractService with the
 * oxide overlay deliberately disabled (the run's own deployments are its source of truth), so the
 * manifest is loaded here rather than through `ContractService.oxideTuple()`. Every network takes the
 * `OXIDE_MANIFEST_URL`/`OXIDE_PORTAL` pair from its caller — a URL, or a local path for a manifest
 * the sandbox wrote — and there is no baked per-network pointer to fall back to.
 *
 * The source is returned alongside the tuple: the deployment manifest pins the entry this read
 * resolved. The pin must be its deployment's fee-token bridge, where names register and ClaimFPC's
 * rails point.
 *
 * The FeePool's FPC funder is returned too. A ClaimFPC rail relays to it, and the tuple carries
 * only `fpcFunder`, the funder of one bridge.
 */
import { readFileSync } from "node:fs"
import type { Network } from "@obsidion/core/constants"
import { feeTokenBridge, pinnedOxideDeployment, selectDeployment } from "@obsidion/core/oxide"
import type { OxideEnvTuple } from "@obsidion/core/types"

export interface OxideTupleForDeploy {
  tuple: OxideEnvTuple
  /** The pinned deployment's `fees.fpcFunderFeePool` as the manifest gives it, unchecked. */
  fpcFunderFeePool: unknown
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
  const { deployment, pinned } = pinnedOxideDeployment(manifest, { portal })
  const feeBridge = feeTokenBridge(deployment)
  if (feeBridge && feeBridge.portal.toLowerCase() !== pinned.portal.toLowerCase()) {
    throw new Error(
      `OXIDE_PORTAL ${pinned.portal} is not the fee-token bridge of deployment ${deployment.label}; pin ${feeBridge.portal}`,
    )
  }
  const { fees } = selectDeployment(manifest, { portal })
  const fpcFunderFeePool =
    typeof fees === "object" && fees !== null
      ? (fees as Record<string, unknown>).fpcFunderFeePool
      : undefined
  return { tuple: pinned.tuple, fpcFunderFeePool, manifestUrl }
}

async function readManifest(pointer: string): Promise<unknown> {
  if (!/^https?:\/\//.test(pointer)) return JSON.parse(readFileSync(pointer, "utf8"))
  const response = await fetch(pointer)
  if (!response.ok) throw new Error(`oxide manifest HTTP ${response.status} (${pointer})`)
  return response.json()
}
