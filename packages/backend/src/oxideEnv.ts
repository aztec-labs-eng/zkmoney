/**
 * The oxide env tuple for a deploy target, sdk-free so registry tooling (emit-manifest-contracts)
 * can load it without the @obsidion/sdk build. `deployContracts` runs ContractService with the
 * oxide overlay deliberately disabled (the local registry file is its source of truth), so the
 * manifest is loaded here rather than through `getOxideClient()`. Sandbox reads the file
 * `deploySandboxOxide.ts` just wrote; other networks take the `OXIDE_MANIFEST_URL`/`OXIDE_VERSION`
 * pair, which the caller supplies — there is no baked per-network pointer to fall back to.
 */
import { readFileSync } from "fs"
import { Network } from "@obsidion/core/constants"
import { extractOxideEnvTuple } from "@obsidion/core/oxide"
import type { OxideEnvTuple } from "@obsidion/core/types"

export async function loadOxideTupleForDeploy(
  network: Network,
  sandboxManifestPath: string,
): Promise<OxideEnvTuple> {
  const override = process.env.OXIDE_MANIFEST_URL
  if (network === Network.SANDBOX && !override) {
    const manifest = JSON.parse(readFileSync(sandboxManifestPath, "utf8"))
    const version = process.env.OXIDE_SANDBOX_VERSION || "v4"
    return extractOxideEnvTuple(manifest, version).tuple
  }

  const manifestUrl = override
  const version = process.env.OXIDE_VERSION
  if (!manifestUrl || !version) {
    throw new Error(
      `no oxide manifest pointer for network "${network}" — set OXIDE_MANIFEST_URL and OXIDE_VERSION`,
    )
  }
  const response = await fetch(manifestUrl)
  if (!response.ok) throw new Error(`oxide manifest HTTP ${response.status} (${manifestUrl})`)
  return extractOxideEnvTuple(await response.json(), version).tuple
}
