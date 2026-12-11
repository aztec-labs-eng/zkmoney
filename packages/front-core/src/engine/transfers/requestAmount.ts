import { parseUnits } from "viem"
import { DEFAULT_DECIMALS } from "@obsidion/core/constants"
import { requestAmountBucket } from "../page/amountBucket"
import { isSafeAmountNumber, normalizeAmountInput } from "../../utils/amountInput"
import { validateAmount } from "../../utils/validate"

/** Dollar amount for a request: strictly positive and finite, optional leading "$". */
export function parseRequestAmount(input: string): number | null {
  const text = requestAmountText(input)
  return text !== null && isSafeAmountNumber(text) ? Number(text) : null
}

/** The analytics bucket of a typed or linked dollar amount, exact; "any" when it does not read. */
export function typedAmountBucket(input: string): string {
  const text = requestAmountText(input)
  return text === null
    ? "any"
    : requestAmountBucket(parseUnits(text, DEFAULT_DECIMALS), DEFAULT_DECIMALS)
}

/** The amount's decimal text, when it reads as a positive amount. */
function requestAmountText(input: string): string | null {
  const raw = input.trim().replace(/^\$/, "")
  if (!raw) return null
  const text = normalizeAmountInput(raw)
  return validateAmount(text) ? text : null
}
