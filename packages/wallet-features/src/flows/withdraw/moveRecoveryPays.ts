import { formatUnits } from "viem"
import { tokenAmount, type HoldingPrice, type MoveRecord } from "@obsidion/front-core/headless"
import { usdAtomicFloor } from "../../format"
import exitCopy from "../../withdraw/SwapExitModal/SwapExitModal.copy"

export function moveRecoveryPays(
  move: Pick<MoveRecord, "rail" | "direction" | "amount" | "quote">,
  price: Pick<HoldingPrice, "shareSymbol" | "shareDecimals"> | undefined,
): { symbol: string; amount?: string } {
  if (move.rail === "executor" && move.direction === "out") {
    if (!price) return { symbol: exitCopy.shares }
    const shares = tokenAmount(formatUnits(move.amount, price.shareDecimals))
    return { symbol: price.shareSymbol, amount: `${shares} ${price.shareSymbol}` }
  }
  const value = move.direction === "in" ? move.amount : move.quote?.expectedOut
  return { symbol: "DAI", amount: value === undefined ? undefined : usdAtomicFloor(value) }
}
