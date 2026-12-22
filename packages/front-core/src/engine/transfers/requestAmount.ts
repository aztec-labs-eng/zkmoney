import { parseUnits } from "viem"
import { DEFAULT_DECIMALS } from "@obsidion/core/constants"
import { requestAmountBucket } from "../page/amountBucket"
import { isSafeAmountNumber, normalizeAmountInput } from "../../utils/amountInput"
import { decimalPlaces, isDecimalAmount, validateAmount } from "../../utils/validate"

export function parseRequestAmount(input: string): number | null {
  const raw = input.trim().replace(/^\$/, "")
  if (!raw) return null
  const text = normalizeAmountInput(raw)
  return validateAmount(text) && isSafeAmountNumber(text) ? Number(text) : null
}

export function typedAmountBucket(input: string): string {
  const text = normalizeAmountInput(input.trim().replace(/^\$/, ""))
  if (!isDecimalAmount(text) || decimalPlaces(text) > DEFAULT_DECIMALS) return "any"
  const atomic = parseUnits(text, DEFAULT_DECIMALS)
  return atomic > 0n ? requestAmountBucket(atomic, DEFAULT_DECIMALS) : "any"
}
