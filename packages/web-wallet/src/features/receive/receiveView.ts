/** Pure view logic for the Receive flow. Kept UI-free so vitest covers it. */
import { amountError, decimalInput, parseAmount } from "../../ui/format"

const requestAmountText = (input: string) => decimalInput(input.trim().replace(/^\$/, ""))

/** Dollar amount for a request: strictly positive and finite, optional leading "$". */
export function parseRequestAmount(input: string): number | null {
  const n = parseAmount(requestAmountText(input))
  return Number.isFinite(n) && n > 0 ? n : null
}

/** Why `parseRequestAmount` rejects typed text; nothing while the field is empty. */
export function requestAmountError(input: string): string | undefined {
  const text = requestAmountText(input)
  if (!text) return undefined
  return amountError(text) ?? (Number(text) > 0 ? undefined : "Enter an amount above $0.")
}
