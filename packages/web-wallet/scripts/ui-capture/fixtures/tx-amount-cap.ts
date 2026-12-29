import * as actual from "../../../../wallet-features/src/flows/token/useTxAmountCap"
import { ETH_ROW_CAP, investFixture, WETH } from "./invest-seed"
export * from "../../../../wallet-features/src/flows/token/useTxAmountCap"

/** Under the invest fixture the ETH row's cap is staging's: the demo deployment has no such row. */
export const useRowTxAmountCap: typeof actual.useRowTxAmountCap = (session, rowToken) => {
  const cap = actual.useRowTxAmountCap(session, rowToken)
  return investFixture() && rowToken?.toLowerCase() === WETH.toLowerCase() ? ETH_ROW_CAP : cap
}
