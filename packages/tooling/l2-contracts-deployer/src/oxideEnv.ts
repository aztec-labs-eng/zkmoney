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
 */
import { readFileSync } from "node:fs"
import type { Network } from "@obsidion/core/constants"
import { feeTokenBridge, pinnedOxideDeployment } from "@obsidion/core/oxide"
import type { OxideEnvTuple } from "@obsidion/core/types"

export interface OxideTupleForDeploy {
  tuple: OxideEnvTuple
  /** Where the manifest was read from. */
  manifestUrl: string
  /** Every bridge of the pinned deployment, the pinned one included. */
  bridges: readonly OxideEnvTuple[]
  /** The `FPCFunderFeePool` of the pinned deployment's fees, when the manifest lists one. */
  fpcFunderFeePool?: string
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
  const fpcFunderFeePool = feesFunder(manifest, pinned.portal)
  return {
    tuple: pinned.tuple,
    manifestUrl,
    bridges: deployment.bridges.map((bridge) => bridge.tuple),
    ...(fpcFunderFeePool ? { fpcFunderFeePool } : {}),
  }
}

/** `fees.fpcFunderFeePool` of the deployment that lists `portal`. The parsed tuple does not carry the fees. */
function feesFunder(manifest: unknown, portal: string): string | undefined {
  const deployments = (manifest as { deployments?: unknown }).deployments
  if (!Array.isArray(deployments)) return undefined
  const lists = (value: unknown) =>
    typeof value === "string" && value.toLowerCase() === portal.toLowerCase()
  const deployment = deployments.find(
    (entry: { portal?: unknown; bridges?: { portal?: unknown }[] }) =>
      lists(entry.portal) ||
      (Array.isArray(entry.bridges) && entry.bridges.some((b) => lists(b?.portal))),
  ) as { fees?: { fpcFunderFeePool?: unknown } } | undefined
  const funder = deployment?.fees?.fpcFunderFeePool
  return typeof funder === "string" ? funder : undefined
}

async function readManifest(pointer: string): Promise<unknown> {
  if (!/^https?:\/\//.test(pointer)) return JSON.parse(readFileSync(pointer, "utf8"))
  const response = await fetch(pointer)
  if (!response.ok) throw new Error(`oxide manifest HTTP ${response.status} (${pointer})`)
  return response.json()
}
