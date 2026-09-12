/**
 * Registration deposit terms shown on the "Deposit for instant access" row (registration-fee.md
 * Campaign). The AUTHORITATIVE amounts are on-chain immutables (`AccountRegistry.REGISTRATION_MIN` /
 * `REGISTRATION_FEE`) the wallet reads at deposit time; this standalone site can't read the chain, so
 * it shows the deployment's configured quote (`VITE_REGISTRATION_*`) and otherwise falls back to the
 * values in `@obsidion/core/constants`.
 *
 * The split is a $5 activation minimum plus a $10 tag fee — $15 to register without earning the tag,
 * $5 with it, since earning signs the fee away and never the minimum.
 */

import {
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

/**
 * Tokens the deposit may be sent in, comma-separated. The registration SIPA settles USDC and USDT to
 * DAI on mainnet, so the default quotes all three; a single-token deployment names just that one.
 */
export const REGISTRATION_TOKENS = (
  import.meta.env.VITE_REGISTRATION_TOKEN_SYMBOL || "DAI,USDC,USDT"
)
  .split(",")
  .map((s: string) => s.trim())
  .filter(Boolean)
export const REGISTRATION_TOKEN_DECIMALS = Number(
  import.meta.env.VITE_REGISTRATION_TOKEN_DECIMALS || 18,
)

/** "$15" when several dollar stables are accepted, "15 TEST" when one token is. */
function amountLabel(total: bigint): string {
  const value = formatUnits(total, REGISTRATION_TOKEN_DECIMALS)
  return REGISTRATION_TOKENS.length > 1 ? `$${value}` : `${value} ${REGISTRATION_TOKENS[0]}`
}

/** "Deposit $15 in DAI, USDC or USDT" / "Deposit 15 TEST". */
function depositLabel(total: bigint): string {
  if (REGISTRATION_TOKENS.length < 2) return `Deposit ${amountLabel(total)}`
  const list = `${REGISTRATION_TOKENS.slice(0, -1).join(", ")} or ${REGISTRATION_TOKENS.at(-1)}`
  return `Deposit ${amountLabel(total)} in ${list}`
}

/** What a deposit must cover to register instantly: floor + fee, in the token's base units. */
export const REGISTRATION_DEPOSIT_TOTAL = REGISTRATION_MIN + REGISTRATION_FEE

/** What the operator signed for one name: the floor plus the fee it defines, already authoritative. */
export function signedTermsLabel(terms: { fee: string; minDeposit: string }): string | null {
  const total = BigInt(terms.minDeposit) + BigInt(terms.fee)
  if (total <= 0n) return null
  return depositLabel(total)
}

/** "Deposit $15 in DAI, USDC or USDT" once amounts are configured; null while the total is still 0.
 * An earned tag waives the fee, so only the activation minimum is quoted. */
export function depositAmountLabel(tagEarned = false): string | null {
  const total = tagEarned ? REGISTRATION_MIN : REGISTRATION_DEPOSIT_TOTAL
  if (total <= 0n) return null
  return depositLabel(total)
}

/** Just the amount ("$15"), for copy that supplies its own verb; null while nothing is quoted. */
export function depositAmountOnly(tagEarned = false): string | null {
  const total = tagEarned ? REGISTRATION_MIN : REGISTRATION_DEPOSIT_TOTAL
  if (total <= 0n) return null
  return amountLabel(total)
}
