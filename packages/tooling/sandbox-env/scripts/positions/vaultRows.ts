// `vaults.json` names the sandbox's vaults by tag; the profile lists the positions deployed for them.
import type { OxideDeployment } from "@obsidion/core/oxide"
import { listPositions, positionCatalog } from "@obsidion/front-core/positions"
import type { PositionListing, PositionSummary } from "@obsidion/front-core/positions"
import { VAULT_CONVERSIONS } from "@obsidion/sdk"
import { positionFeatureKey, type SandboxVault } from "../lib/sandboxVaults.js"

/** The feature the deploy names a `vaults.json` entry by. */
export const vaultFeatureId = (
  deployment: Pick<OxideDeployment, "label">,
  vault: Pick<SandboxVault, "tag" | "kind">,
) => `fea-${positionFeatureKey(vault)}-${deployment.label}`

export interface VaultRow {
  vault: SandboxVault
  /** Absent when the profile lists no position for it. */
  summary?: PositionSummary
}

/** Each vault with its position on this sandbox. */
export function vaultRows(
  vaults: readonly SandboxVault[],
  sandbox: {
    deployment: OxideDeployment
    pinned: { portal: string }
    listings: readonly PositionListing[]
  },
): VaultRow[] {
  const catalog = positionCatalog(sandbox.deployment, sandbox.pinned, sandbox.listings)
  const listed = listPositions(catalog, VAULT_CONVERSIONS)
  return vaults.map((vault) => {
    const featureId = vaultFeatureId(sandbox.deployment, vault)
    const summary = listed.find((l) => l.summary.featureId === featureId)?.summary
    return summary ? { vault, summary } : { vault }
  })
}
