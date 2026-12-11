/** The calls a transaction holds: the fee call and `publish_da` take two of the account's five. */
export const MAX_TOKEN_CALLS = 3

/** `amount` in parts of at most `maxNote`, one Vault call each. */
export function splitAmount(amount: bigint, maxNote: bigint): bigint[] {
  if (amount <= 0n) throw new Error("The amount must be above zero")
  const parts: bigint[] = []
  for (let left = amount; left > 0n; ) {
    const part = left > maxNote ? maxNote : left
    parts.push(part)
    left -= part
  }
  if (parts.length > MAX_TOKEN_CALLS) {
    throw new Error(
      `The amount needs ${parts.length} calls and a transaction holds ${MAX_TOKEN_CALLS}: send it in several transactions`,
    )
  }
  return parts
}
