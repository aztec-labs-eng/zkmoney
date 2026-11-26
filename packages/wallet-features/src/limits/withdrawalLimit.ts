// hermes-check: skipped until S9 -- ZKM-2271
/**
 * The words for front-core's withdrawal limit rule (`withdrawalLimitProblem`), and the throw that
 * carries them to the gateways.
 */
import { DEFAULT_DECIMALS, PUBLIC_TX_LIMIT_USD } from "@obsidion/core/constants"
// eslint-disable-next-line @typescript-eslint/no-restricted-imports -- ZKM-2271
import { withdrawalLimitProblem, type LimitProblem } from "@obsidion/front-core/headless"
import { formatPublicLimit } from "./publicLimitWords"

/** Why a burn is refused: a withdrawal from the balance, or a link's whole escrow sent to Ethereum. */
export function withdrawalLimitRefusal(
  problem: LimitProblem,
  subject: "withdrawal" | "link" = "withdrawal",
): string {
  const limit = formatPublicLimit()
  if (subject === "link") {
    const route = "so it cannot be claimed to an Ethereum wallet."
    return problem === "valuation"
      ? `This link's token cannot be checked against the ${limit} withdrawal limit, ${route}`
      : problem === "public"
      ? `This link holds more than the ${limit} withdrawal limit, ${route}`
      : `This link holds more than the network allows in one withdrawal, ${route}`
  }
  return problem === "valuation"
    ? `This token can't be checked against the ${limit} withdrawal limit.`
    : problem === "public"
    ? `This withdrawal is over the ${limit} limit, fees included.`
    : "This withdrawal is over the network's maximum per withdrawal."
}

/** Throws the refusal for a burn over the limit. Gateways call it before anything is signed or recorded. */
export function assertWithinWithdrawalLimit(
  debitAtomic: bigint,
  txAmountCap: bigint,
  subject?: "withdrawal" | "link",
  decimals?: number,
): void {
  const problem = withdrawalLimitProblem(debitAtomic, txAmountCap, decimals)
  // eslint-disable-next-line no-restricted-syntax -- ZKM-1671
  if (problem) throw new Error(withdrawalLimitRefusal(problem, subject))
}

/** Why a send can't go, or undefined. */
export function sendLimitError(
  amountAtomic: bigint,
  decimals = DEFAULT_DECIMALS,
): string | undefined {
  if (amountAtomic <= BigInt(PUBLIC_TX_LIMIT_USD) * 10n ** BigInt(decimals)) return undefined
  return `Over the ${formatPublicLimit()} limit per send`
}
