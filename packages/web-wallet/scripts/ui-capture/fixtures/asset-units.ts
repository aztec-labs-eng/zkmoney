import * as actual from "../../../../wallet-features/src/flows/token/useAssetUnits"
import { selectAssetUnits } from "../../../../wallet-features/src/flows/token/assetUnits"
import { INVEST_ASSET, investFixture } from "./invest-seed"
export * from "../../../../wallet-features/src/flows/token/useAssetUnits"

/**
 * The units of the invest fixture's one asset, which no deployment reads here; none while
 * `?investRead=pending|failed` holds the investing assets unread.
 */
export const useAssetUnits: typeof actual.useAssetUnits = (session) => {
  const read = actual.useAssetUnits(session)
  if (!investFixture()) return read
  if (new URLSearchParams(location.search).get("investRead")) return undefined
  return selectAssetUnits(
    { status: "ready", value: [INVEST_ASSET], refreshing: false },
    session.page.config.investCopy,
  )
}

/**
 * The fixture's one asset's token, unless `?investRead=pending` holds the deployment unread or
 * `?investRead=failed` fails its read.
 */
export const useDeploymentInvestTokens: typeof actual.useDeploymentInvestTokens = (session) => {
  const read = actual.useDeploymentInvestTokens(session)
  if (!investFixture()) return read
  const held = new URLSearchParams(location.search).get("investRead")
  if (held) return held === "failed" ? null : undefined
  return new Set([INVEST_ASSET.held.underlying.toLowerCase()])
}
