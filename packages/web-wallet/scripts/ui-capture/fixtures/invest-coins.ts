import * as actual from "../../../../wallet-features/src/flows/deposit/useInvestCoins"
import { selectInvestCoins } from "../../../../wallet-features/src/flows/deposit/investDeposit"
import { investFixture, investLine } from "./invest-seed"
export * from "../../../../wallet-features/src/flows/deposit/useInvestCoins"

/** Add money's investing coins over the fixture's line, which no deployment reads here. */
export const useInvestCoins: typeof actual.useInvestCoins = (
  session,
  tokens,
  offered,
  settling,
) => {
  const read = actual.useInvestCoins(session, tokens, offered, settling)
  const kind = investFixture()
  return kind ? selectInvestCoins(investLine(kind).lines, tokens, offered, settling) : read
}
