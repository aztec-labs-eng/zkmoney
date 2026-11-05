// `holdings.json` names the sandbox's holdings by tag; the profile lists the ones deployed for them.
import { holdingFeatureId } from "@obsidion/core/oxide"
import type { OxideDeployment } from "@obsidion/core/oxide"
import { holdingCatalog, listHoldings } from "@obsidion/front-core/holdings"
import type { HoldingListing, HoldingSummary } from "@obsidion/front-core/holdings"
import { HOLDING_ADAPTERS } from "@obsidion/sdk"
import type { SandboxHolding } from "../lib/sandboxHoldings.js"

/** The feature the deploy names a `holdings.json` entry by. */
export const holdingFeatureIdOf = (
  deployment: Pick<OxideDeployment, "label">,
  holding: Pick<SandboxHolding, "kind" | "tag">,
) => holdingFeatureId(holding.kind, holding.tag, deployment.label)

export interface HoldingRow {
  holding: SandboxHolding
  /** Absent when the profile lists none for it. */
  summary?: HoldingSummary
}

/** Each holding with its summary on this sandbox. */
export function holdingRows(
  holdings: readonly SandboxHolding[],
  sandbox: {
    deployment: OxideDeployment
    pinned: { portal: string }
    listings: readonly HoldingListing[]
  },
): HoldingRow[] {
  const catalog = holdingCatalog(sandbox.deployment, sandbox.pinned, sandbox.listings)
  const listed = listHoldings(catalog, HOLDING_ADAPTERS)
  return holdings.map((holding) => {
    const featureId = holdingFeatureIdOf(sandbox.deployment, holding)
    const summary = listed.find((l) => l.summary.featureId === featureId)?.summary
    return summary ? { holding, summary } : { holding }
  })
}
