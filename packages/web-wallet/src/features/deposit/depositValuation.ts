import { depositTokenValuation, type UsdValuation } from "@obsidion/front-core"
import type { DepositTokenOption, DepositTokens } from "./loadDepositFacts"

/** The picked token's USD valuation for the published limit: nominal for every token the table accepts. */
export function depositValuation(
  token: Pick<DepositTokenOption, "address">,
  tokens: Pick<DepositTokens, "options">,
): UsdValuation | undefined {
  return depositTokenValuation({
    accepted: tokens.options.map((t) => t.address),
    token: token.address,
  })
}
