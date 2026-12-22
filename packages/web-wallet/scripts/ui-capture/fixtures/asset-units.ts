import * as actual from "../../../../wallet-features/src/flows/token/useAssetUnits"
import { selectAssetUnits } from "../../../../wallet-features/src/flows/token/assetUnits"
import { INVEST_ASSET, investFixture } from "./invest-seed"
export * from "../../../../wallet-features/src/flows/token/useAssetUnits"

export const useAssetUnits: typeof actual.useAssetUnits = (session) => {
  const read = actual.useAssetUnits(session)
  if (!investFixture()) return read
  if (new URLSearchParams(location.search).get("investRead")) return undefined
  return selectAssetUnits(
    { status: "ready", value: [INVEST_ASSET], refreshing: false },
    session.page.config.investCopy,
  )
}

export const useDeploymentInvestTokens: typeof actual.useDeploymentInvestTokens = (session) => {
  const read = actual.useDeploymentInvestTokens(session)
  if (!investFixture()) return read
  const held = new URLSearchParams(location.search).get("investRead")
  if (held) return held === "failed" ? null : undefined
  return new Set([INVEST_ASSET.held.underlying.toLowerCase()])
}
