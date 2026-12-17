import * as actual from "../../../../wallet-features/src/flows/token/useAssetUnits"
import { selectAssetUnits } from "../../../../wallet-features/src/flows/token/assetUnits"
import { INVEST_ASSET, investFixture } from "./invest-seed"
export * from "../../../../wallet-features/src/flows/token/useAssetUnits"

/** The units of the invest fixture's one asset, which no deployment reads here. */
export const useAssetUnits: typeof actual.useAssetUnits = (session) => {
  const read = actual.useAssetUnits(session)
  return investFixture()
    ? selectAssetUnits(
        { status: "ready", value: [INVEST_ASSET], refreshing: false },
        session.page.config.investCopy,
      )
    : read
}
