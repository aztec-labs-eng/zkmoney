import * as actual from "../../../../wallet-features/src/flows/withdraw/investWithdrawFlow"
import type { InvestWithdrawRequest } from "../../../../wallet-features/src/flows/withdraw/investWithdraw"
import { investFixture, investWithdrawQuote } from "./invest-seed"
export * from "../../../../wallet-features/src/flows/withdraw/investWithdrawFlow"

/** A withdrawal as ETH priced from the invest fixture: the demo has no L1 to simulate it on. */
export const investWithdrawQuotes: typeof actual.investWithdrawQuotes = (query, page) =>
  investFixture()
    ? query<[InvestWithdrawRequest], ReturnType<typeof investWithdrawQuote>>(
        "investWithdrawQuote",
        {
          load: async ({ amount, chainId, token }) =>
            investWithdrawQuote(amount, chainId, page.config.l1ChainId, token),
          stale: 0,
        },
      )
    : actual.investWithdrawQuotes(query, page)
