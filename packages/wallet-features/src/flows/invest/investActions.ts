import type { DepositTokens, InvestLineFigures } from "@obsidion/front-core/headless"
import type { ActionState } from "../../actionGate"
import { investDepositCoin } from "../deposit/investDeposit"

/**
 * What an investing asset's Deposit and Withdraw do. `deposit`: `sheet` opens the asset's deposit
 * sheet, `page` the deposit page, which carries the step an account still claiming its name or
 * owing its registration takes first; absent while the asset takes no deposit, as a delisted one
 * or one no deposit coin lands in. `withdraw`: whether the asset has units to withdraw.
 */
export interface InvestActions {
  deposit?: "sheet" | "page"
  withdraw: boolean
}

export function selectInvestActions(
  line: Pick<InvestLineFigures, "asset" | "delisted" | "units"> | undefined,
  tokens: Pick<DepositTokens, "options"> | undefined,
  account: Pick<ActionState, "named" | "claimPending" | "depositOwed">,
): InvestActions {
  const settled = account.named && !account.claimPending && !account.depositOwed
  const takes = line && !line.delisted && tokens && investDepositCoin(tokens, line.asset)
  return {
    ...(takes ? { deposit: settled ? ("sheet" as const) : ("page" as const) } : {}),
    withdraw: !!line?.units,
  }
}
