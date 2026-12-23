/** How a withdrawal over the network's maximum goes out: as several burns, each within it. */

/** The burns one debit goes out as, in two sizes one base unit apart. */
export interface WithdrawalParts {
  count: bigint
  /** What each of the first `largerCount` parts debits, and the most any part does. */
  larger: bigint
  /** Zero when the debit divides evenly: every part is then `smaller`, which equals `larger`. */
  largerCount: bigint
  /** What each of the other parts debits. */
  smaller: bigint
}

const ceilDiv = (a: bigint, b: bigint): bigint => (a + b - 1n) / b

/**
 * The fewest parts of at most `partMaxAtomic` that add up to `debitAtomic`, as equal as they go.
 * Undefined when there is nothing to debit, or when a part can hold nothing.
 */
export function withdrawalParts(
  debitAtomic: bigint,
  partMaxAtomic: bigint,
): WithdrawalParts | undefined {
  if (debitAtomic <= 0n || partMaxAtomic <= 0n) return undefined
  const count = ceilDiv(debitAtomic, partMaxAtomic)
  const smaller = debitAtomic / count
  const largerCount = debitAtomic % count
  return { count, larger: largerCount > 0n ? smaller + 1n : smaller, largerCount, smaller }
}

/**
 * The debit that lands `receivedAtomic` in total when each part pays `feeAtomic` out of its own
 * amount. {@link withdrawalParts} splits it into as many parts as it pays fees for. Undefined when
 * the fee takes a whole part.
 */
export function debitForReceived(
  receivedAtomic: bigint,
  partMaxAtomic: bigint,
  feeAtomic: bigint,
): bigint | undefined {
  const landsPerPart = partMaxAtomic - feeAtomic
  if (landsPerPart <= 0n) return undefined
  return receivedAtomic + ceilDiv(receivedAtomic, landsPerPart) * feeAtomic
}
