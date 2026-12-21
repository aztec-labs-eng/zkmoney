import * as actual from "../../../../wallet-features/src/flows/invest/useInvest"
import { INVEST_ASSET, investFixture, investLine } from "./invest-seed"
export * from "../../../../wallet-features/src/flows/invest/useInvest"

/** Investments under the fixture: its one asset, priced, with no deployment to read it from. */
export const useInvest: typeof actual.useInvest = (session) => {
  const read = actual.useInvest(session)
  const kind = investFixture()
  return kind ? { ...investLine(kind), available: true } : read
}

export const useSpotAssets: typeof actual.useSpotAssets = (session) => {
  const read = actual.useSpotAssets(session)
  return investFixture() ? [INVEST_ASSET] : read
}

export const useLandingAssets: typeof actual.useLandingAssets = (session) => {
  const read = actual.useLandingAssets(session)
  return investFixture() ? [INVEST_ASSET] : read
}

/**
 * The fixture's one asset's token, unless `?investRead=pending` holds the deployment unread, or
 * `?investRead=gaveUp` gives its read up.
 */
export const useDeploymentInvestTokens: typeof actual.useDeploymentInvestTokens = (session) => {
  const read = actual.useDeploymentInvestTokens(session)
  if (!investFixture()) return read
  const held = new URLSearchParams(location.search).get("investRead")
  if (held) return held === "gaveUp" ? null : undefined
  return new Set([INVEST_ASSET.held.underlying.toLowerCase()])
}
