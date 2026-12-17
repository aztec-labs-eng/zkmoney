import type { DepositTokenOption, DepositTokens, Session } from "@obsidion/front-core/headless"
import { useStore } from "@obsidion/front-core/react"
import { selectInvestCoins, type InvestCoin } from "./investDeposit"

/** The coins Add money lists after Wallet's that land in an investing asset, as `selectInvestCoins` picks them. */
export function useInvestCoins(
  { investLine }: Pick<Session, "investLine">,
  tokens: Pick<DepositTokens, "options">,
  offered: readonly Pick<DepositTokenOption, "symbol">[],
  settling: boolean,
): InvestCoin[] {
  const { lines } = useStore(investLine)
  return selectInvestCoins(lines, tokens, offered, settling)
}
