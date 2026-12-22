import { parseUnits } from "viem"
import { WalletError } from "@obsidion/core/errors"

export function parseEscrowAmount(
  amount: string,
  decimals: number,
): { atomic: bigint; human: number } {
  const normalized = amount.replace(/,/g, ".")
  const atomic = parseUnits(normalized, decimals)
  const human = parseFloat(normalized)
  if (human > 0 && atomic === 0n) {
    throw new WalletError(
      "amount.belowUnit",
      `amount ${normalized} is below the smallest unit at ${decimals} decimals`,
    )
  }
  return { atomic, human }
}
