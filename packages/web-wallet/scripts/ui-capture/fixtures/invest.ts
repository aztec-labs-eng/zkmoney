import * as actual from "../../../../wallet-features/src/flows/invest/useInvest"
import { INVEST_ASSET, INVEST_LINE, investFixture } from "./invest-seed"
export * from "../../../../wallet-features/src/flows/invest/useInvest"

/** Invest under the fixture: its one asset, held and priced, with no deployment to read it from. */
export const useInvest: typeof actual.useInvest = (session) => {
  const read = actual.useInvest(session)
  return investFixture() ? { ...INVEST_LINE, available: true } : read
}

export const useSpotAssets: typeof actual.useSpotAssets = (session) => {
  const read = actual.useSpotAssets(session)
  return investFixture() ? [INVEST_ASSET] : read
}
