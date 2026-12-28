import { formatUnits } from "viem"
import * as actual from "../../../../front-core/src/engine/deposits/depositQuotes"
import type { DepositDisplayFacts } from "../../../../front-core/src/engine/deposits/depositTokens"
import { ETH_ROW_CAP, investFixture, WETH } from "./invest-seed"
export * from "../../../../front-core/src/engine/deposits/depositQuotes"

/** The ETH row's sweep fee and cap, as staging's forwarding table reads them. */
const FEE = 27n * 10n ** 13n
const ROW: DepositDisplayFacts = {
  fee: formatUnits(FEE, 18),
  token: WETH,
  sweepFeeAtomic: FEE,
  txAmountCap: ETH_ROW_CAP,
}

/** Under the invest fixture the ETH row quotes from the fixture: the demo deployment has no such row. */
export const depositQuotes: typeof actual.depositQuotes = (query, facts) => {
  const quotes = actual.depositQuotes(query, facts)
  const row = query<[], DepositDisplayFacts>("investRowQuote", { load: async () => ROW })
  return (token, intent) =>
    investFixture() && token.toLowerCase() === WETH.toLowerCase() ? row() : quotes(token, intent)
}
