/**
 * Registration deposit terms shown on the "Deposit for instant access" row (registration-fee.md
 * Campaign). The AUTHORITATIVE amounts are on-chain immutables (`AccountRegistry.REGISTRATION_MIN` /
 * `REGISTRATION_FEE`) the wallet reads at deposit time; this standalone site can't read the chain, so
 * it shows the deployment's configured quote (`VITE_REGISTRATION_*`) and otherwise falls back to the
 * values in `@obsidion/core/constants`.
 *
 * The split is a $5 activation minimum plus a $10 tag fee — $15 to register without earning the tag,
 * $5 with it, including the network fee deducted from the opening balance.
 */

import {
  REGISTRATION_EARNED_DEPOSIT_TOTAL,
  REGISTRATION_FEE as CORE_REGISTRATION_FEE,
  REGISTRATION_MIN as CORE_REGISTRATION_MIN,
} from "@obsidion/core/constants"
import { formatUnits } from "viem"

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
 * An earned tag quotes the total including its network fee. */
export function depositAmountLabel(tagEarned = false): string | null {
  const total = tagEarned ? REGISTRATION_EARNED_DEPOSIT_TOTAL : REGISTRATION_DEPOSIT_TOTAL
  if (total <= 0n) return null
  return `Deposit ${formatUnits(total, REGISTRATION_TOKEN_DECIMALS)} ${REGISTRATION_TOKEN_SYMBOL}`
}

/** "$15" from base units — campaign surfaces quote dollars, never token names. */
function dollars(units: bigint): string {
  return `$${formatUnits(units, REGISTRATION_TOKEN_DECIMALS)}`
}

/** "$5" — what an earned tag still deposits to activate; null while nothing is quoted. */
export function earnedDepositDollars(): string | null {
  return REGISTRATION_EARNED_DEPOSIT_TOTAL > 0n ? dollars(REGISTRATION_EARNED_DEPOSIT_TOTAL) : null
}

/** "$15 total · $10 tag + $5 opening balance", under the Buy CTA; null while nothing is quoted. */
export function buyTagHelper(): string | null {
  if (REGISTRATION_DEPOSIT_TOTAL <= 0n) return null
  return `${dollars(REGISTRATION_DEPOSIT_TOTAL)} total · ${dollars(
    REGISTRATION_FEE,
  )} tag + ${dollars(REGISTRATION_MIN)} opening balance`
}

/** Just the amount ("25 DAI"), for copy that supplies its own verb; null while nothing is quoted. */
export function depositAmountOnly(tagEarned = false): string | null {
  const total = tagEarned ? REGISTRATION_EARNED_DEPOSIT_TOTAL : REGISTRATION_DEPOSIT_TOTAL
  if (total <= 0n) return null
  return `${formatUnits(total, REGISTRATION_TOKEN_DECIMALS)} ${REGISTRATION_TOKEN_SYMBOL}`
}
