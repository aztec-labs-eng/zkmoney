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
import { createHash } from "node:crypto"
import { readFileSync } from "node:fs"
import type { Network } from "@obsidion/core/constants"
import { feeTokenBridge, pinnedOxideDeployment } from "@obsidion/core/oxide"
import type { OxideEnvTuple } from "@obsidion/core/types"

export interface OxideTupleForDeploy {
  tuple: OxideEnvTuple
  /** Where the manifest was read from. */
  manifestUrl: string
  manifestSha256?: string
}

export async function loadOxideTupleForDeploy(network: Network): Promise<OxideTupleForDeploy> {
  const manifestUrl = process.env.OXIDE_MANIFEST_URL
  const portal = process.env.OXIDE_PORTAL
  if (!manifestUrl || !portal) {
    throw new Error(
      `no oxide manifest pointer for network "${network}" — set OXIDE_MANIFEST_URL and OXIDE_PORTAL`,
    )
  }
  const { manifest, manifestSha256 } = await readManifest(
    manifestUrl,
    process.env.PLAYGROUND_APP_MANIFEST_SHA256,
  )
  const { deployment, pinned } = pinnedOxideDeployment(manifest, { portal })
  const feeBridge = feeTokenBridge(deployment)
  if (feeBridge && feeBridge.portal.toLowerCase() !== pinned.portal.toLowerCase()) {
    throw new Error(
      `OXIDE_PORTAL ${pinned.portal} is not the fee-token bridge of deployment ${deployment.label}; pin ${feeBridge.portal}`,
    )
  }
  return { tuple: pinned.tuple, manifestUrl, ...(manifestSha256 ? { manifestSha256 } : {}) }
}

async function readManifest(
  pointer: string,
  expectedSha256?: string,
): Promise<{ manifest: unknown; manifestSha256?: string }> {
  if (
    expectedSha256 !== undefined &&
    (!/^[a-f0-9]{64}$/.test(expectedSha256) || !pointer.startsWith("https://"))
  ) {
    throw new Error("playground app manifest pin requires HTTPS and a SHA-256 digest")
  }
  if (!/^https?:\/\//.test(pointer)) return { manifest: JSON.parse(readFileSync(pointer, "utf8")) }
  const response =
    expectedSha256 === undefined
      ? await fetch(pointer)
      : await fetch(pointer, { redirect: "error", signal: AbortSignal.timeout(30_000) })
  if (!response.ok) throw new Error(`oxide manifest HTTP ${response.status} (${pointer})`)
  if (expectedSha256 === undefined) return { manifest: await response.json() }
  const bytes = Buffer.from(await response.arrayBuffer())
  const manifestSha256 = createHash("sha256").update(bytes).digest("hex")
  if (manifestSha256 !== expectedSha256) {
    throw new Error("playground app manifest bytes differ from the publication pin")
  }
  return { manifest: JSON.parse(bytes.toString("utf8")), manifestSha256 }
}
