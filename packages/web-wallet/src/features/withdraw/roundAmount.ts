/**
 * A withdrawal's burn is public on Ethereum, so it is kept to a round figure: at most two significant
 * figures, with the route's fee taken out of it rather than added on top. A burn of $10.068050099…
 * would be unique on L1; $10 shares its figure with every other $10 withdrawal.
 */
export const WITHDRAWAL_SIG_FIGS = 2

export const ROUND_AMOUNT_COPY =
  "Use a round amount like $25 or $1,200: up to two leading digits, so the withdrawal doesn't stand out on Ethereum."

/** "0.0120" → 2, "1200" → 2, "12.5" → 3. */
export function significantFigures(text: string): number {
  return text.replace(/\D/g, "").replace(/^0+|0+$/g, "").length
}

export function roundAmountError(text: string): string | undefined {
  return significantFigures(text) > WITHDRAWAL_SIG_FIGS ? ROUND_AMOUNT_COPY : undefined
}

/** Rounds atomic units down to {@link WITHDRAWAL_SIG_FIGS}: 1234.56 → 1200, 4.11 → 4.1. */
export function floorToSigFigs(atomic: bigint): bigint {
  const step = 10n ** BigInt(Math.max(atomic.toString().length - WITHDRAWAL_SIG_FIGS, 0))
  return atomic - (atomic % step)
}
