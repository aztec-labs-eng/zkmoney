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

export const useInvestingAssets: typeof actual.useInvestingAssets = (session) => {
  const read = actual.useInvestingAssets(session)
  return investFixture() ? { status: "ready", assets: [INVEST_ASSET] } : read
}
