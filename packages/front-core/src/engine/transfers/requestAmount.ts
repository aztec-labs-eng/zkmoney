import { isSafeAmountNumber, normalizeAmountInput } from "../../utils/amountInput"
import { validateAmount } from "../../utils/validate"

/** Dollar amount for a request: strictly positive and finite, optional leading "$". */
export function parseRequestAmount(input: string): number | null {
  const raw = input.trim().replace(/^\$/, "")
  if (!raw) return null
  const text = normalizeAmountInput(raw)
  return validateAmount(text) && isSafeAmountNumber(text) ? Number(text) : null
}
