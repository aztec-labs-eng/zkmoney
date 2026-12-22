import type { DepositTokens, InvestLineFigures } from "@obsidion/front-core/headless"
import type { ActionState } from "../../actionGate"
import { investDepositCoin } from "../deposit/investDeposit"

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
