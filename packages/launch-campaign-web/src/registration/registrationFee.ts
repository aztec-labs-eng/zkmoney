/**
 * Registration deposit terms shown on the "Deposit for instant access" row (registration-fee.md
 * Campaign). The AUTHORITATIVE amounts are on-chain immutables (`AccountRegistry.REGISTRATION_MIN` /
 * `REGISTRATION_FEE`) the wallet reads at deposit time; this standalone site can't read the chain, so
 * it shows the deployment's configured quote (`VITE_REGISTRATION_*`) and otherwise falls back to the
 * values mirrored from `@obsidion/core/constants`.
 *
 * The split is a $5 activation minimum plus a $10 tag fee — $15 to register without earning the tag,
 * $5 with it, since earning signs the fee away and never the minimum.
 */

import { formatUnits } from "viem"

// Byte-for-byte `@obsidion/core/constants`. Mirrored, not imported, so this standalone package
// pulls none of core's @aztec peer-dep tree; tests/registration-fee-parity.test.ts reads core's
// source and fails when the two drift, which is the only thing keeping the copy honest.
export const CORE_REGISTRATION_MIN = 5n * 10n ** 18n
export const CORE_REGISTRATION_FEE = 10n * 10n ** 18n

function bigintEnv(raw: string | undefined, fallback: bigint): bigint {
  if (!raw) return fallback
  try {
    return BigInt(raw)
  } catch {
    return fallback
  }
}

/** `AccountRegistry.REGISTRATION_MIN`, in the fee token's base units. */
export const REGISTRATION_MIN = bigintEnv(
  import.meta.env.VITE_REGISTRATION_MIN,
  CORE_REGISTRATION_MIN,
)
/** `AccountRegistry.REGISTRATION_FEE`, in the fee token's base units. */
export const REGISTRATION_FEE = bigintEnv(
  import.meta.env.VITE_REGISTRATION_FEE,
  CORE_REGISTRATION_FEE,
)

/** Fee token the deposit is quoted in — DAI on mainnet (registration-fee.md §Registry). */
export const REGISTRATION_TOKEN_SYMBOL = import.meta.env.VITE_REGISTRATION_TOKEN_SYMBOL || "DAI"
export const REGISTRATION_TOKEN_DECIMALS = Number(
  import.meta.env.VITE_REGISTRATION_TOKEN_DECIMALS || 18,
)

/** What a deposit must cover to register instantly: floor + fee, in the token's base units. */
export const REGISTRATION_DEPOSIT_TOTAL = REGISTRATION_MIN + REGISTRATION_FEE

/** What the operator signed for one name: the floor plus the fee it defines, already authoritative. */
export function signedTermsLabel(terms: { fee: string; minDeposit: string }): string | null {
  const total = BigInt(terms.minDeposit) + BigInt(terms.fee)
  if (total <= 0n) return null
  return `Deposit ${formatUnits(total, REGISTRATION_TOKEN_DECIMALS)} ${REGISTRATION_TOKEN_SYMBOL}`
}

/** "Deposit 25 DAI" once amounts are configured; null while the total is still 0 (nothing to quote).
 * An earned tag waives the fee, so only the activation minimum is quoted. */
export function depositAmountLabel(tagEarned = false): string | null {
  const total = tagEarned ? REGISTRATION_MIN : REGISTRATION_DEPOSIT_TOTAL
  if (total <= 0n) return null
  return `Deposit ${formatUnits(total, REGISTRATION_TOKEN_DECIMALS)} ${REGISTRATION_TOKEN_SYMBOL}`
}

/** Just the amount ("25 DAI"), for copy that supplies its own verb; null while nothing is quoted. */
export function depositAmountOnly(tagEarned = false): string | null {
  const total = tagEarned ? REGISTRATION_MIN : REGISTRATION_DEPOSIT_TOTAL
  if (total <= 0n) return null
  return `${formatUnits(total, REGISTRATION_TOKEN_DECIMALS)} ${REGISTRATION_TOKEN_SYMBOL}`
}
