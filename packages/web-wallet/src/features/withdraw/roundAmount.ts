/** A burn is public on Ethereum: $10 hides among every other $10 withdrawal, $10.068050099… is unique. */
const SIG_FIGS = 2

export const ROUND_AMOUNT_COPY =
  "Use a round amount like $25 or $1200: up to two leading digits, so the withdrawal doesn't stand out on Ethereum."

/** "0.0120" and "1200" pass, "12.5" does not. */
export function roundAmountError(text: string): string | undefined {
  const figures = text.replace(/\D/g, "").replace(/^0+|0+$/g, "").length
  return figures > SIG_FIGS ? ROUND_AMOUNT_COPY : undefined
}

/** Rounds atomic units down to {@link SIG_FIGS}: 1234.56 → 1200, 4.11 → 4.1. */
export function floorToSigFigs(atomic: bigint): bigint {
  const step = 10n ** BigInt(Math.max(atomic.toString().length - SIG_FIGS, 0))
  return atomic - (atomic % step)
}
