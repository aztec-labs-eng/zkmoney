// hermes-check: skipped until S9 -- ZKM-2271
/** Pure view logic for the Receive flow. Kept UI-free so vitest covers it. */
// eslint-disable-next-line @typescript-eslint/no-restricted-imports -- ZKM-2271
import {
  isSafeAmountNumber,
  normalizeAmountInput,
  validateAmount,
} from "@obsidion/front-core/headless"

/** Dollar amount for a request: strictly positive and finite, optional leading "$". */
export function parseRequestAmount(input: string): number | null {
  const raw = input.trim().replace(/^\$/, "")
  if (!raw) return null
  const text = normalizeAmountInput(raw)
  return validateAmount(text) && isSafeAmountNumber(text) ? Number(text) : null
}
