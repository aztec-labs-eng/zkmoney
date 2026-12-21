import type { DepositTokens, InvestLineFigures } from "@obsidion/front-core/headless"
import type { ActionState } from "../../actionGate"
import { investDepositCoin } from "../deposit/investDeposit"

/**
 * What an investing asset's Buy, Sell, Deposit and Withdraw do. `buy` and `sell`: whether each
 * shows, which needs a session that quotes trades and a trade the profile names for the asset; a
 * delisted asset takes no buy, and one not held no sale. `deposit`: `sheet` opens the asset's deposit
 * sheet, `page` the deposit page, which carries the step an account still claiming its name or
 * owing its registration takes first; absent while the asset takes no deposit, as a delisted one
 * or one no deposit coin lands in. `withdraw`: whether the asset has units to withdraw.
 */
export interface InvestActions {
  buy: boolean
  sell: boolean
  deposit?: "sheet" | "page"
  withdraw: boolean
}

export function selectInvestActions(
  line: Pick<InvestLineFigures, "asset" | "delisted" | "units"> | undefined,
  tokens: Pick<DepositTokens, "options"> | undefined,
  account: Pick<ActionState, "named" | "claimPending" | "depositOwed">,
  quotes: boolean,
): InvestActions {
  const trades = quotes && !!line?.asset.trade
  const settled = account.named && !account.claimPending && !account.depositOwed
  const takes = line && !line.delisted && tokens && investDepositCoin(tokens, line.asset)
  return {
    buy: trades && !line?.delisted,
    sell: trades && !!line?.units,
    ...(takes ? { deposit: settled ? ("sheet" as const) : ("page" as const) } : {}),
    withdraw: !!line?.units,
  }
}
