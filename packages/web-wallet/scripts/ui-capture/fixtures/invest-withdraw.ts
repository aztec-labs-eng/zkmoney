import * as actual from "../../../../wallet-features/src/flows/invest/investWithdrawFlow"
import type { InvestWithdrawRequest } from "../../../../wallet-features/src/flows/invest/investWithdraw"
import { investFixture, investWithdrawQuote } from "./invest-seed"
export * from "../../../../wallet-features/src/flows/invest/investWithdrawFlow"

/** A withdrawal as ETH priced from the invest fixture: the demo has no L1 to simulate it on. */
export const investWithdrawQuotes: typeof actual.investWithdrawQuotes = (query, page) =>
  investFixture()
    ? query<[InvestWithdrawRequest], ReturnType<typeof investWithdrawQuote>>(
        "investWithdrawQuote",
        { load: async ({ amount, proverTip }) => investWithdrawQuote(amount, proverTip), stale: 0 },
      )
    : actual.investWithdrawQuotes(query, page)
