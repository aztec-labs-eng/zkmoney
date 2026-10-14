/**
 * Registration deposit terms shown on the "Deposit for instant access" row (registration-fee.md
 * Campaign). This standalone site cannot read the chain, so it quotes what the wallet asks every
 * registration to deposit: a build-time constant per kind. `VITE_REGISTRATION_ASK_DEPOSIT_TOTAL`
 * and `VITE_REGISTRATION_EARNED_ASK_DEPOSIT_TOTAL` override it per deployment.
 */

import { REGISTRATION_ASK_DEPOSIT_TOTAL } from "@obsidion/core/constants"
import type { RegistrationKind } from "@obsidion/core/types"
import { formatUnits } from "viem"

function bigintEnv(raw: string | undefined, fallback: bigint): bigint {
  if (!raw) return fallback
  try {
    return BigInt(raw)
  } catch {
    return fallback
  }
}

/** Fee token the deposit is quoted in — DAI on mainnet (registration-fee.md §Registry). */
export const REGISTRATION_TOKEN_SYMBOL = import.meta.env.VITE_REGISTRATION_TOKEN_SYMBOL || "DAI"
export const REGISTRATION_TOKEN_DECIMALS = Number(
  import.meta.env.VITE_REGISTRATION_TOKEN_DECIMALS || 18,
)

/** The kind a waiver flag stands for: true is an earned tag, anything else is the standard schedule. */
export function registrationKind(earned: boolean | undefined): RegistrationKind {
  return earned === true ? "earned_tag" : "standard"
}

// Read as literals: Vite substitutes `import.meta.env.X` at build time, and a computed key is not
// substituted at all.
function askOverride(kind: RegistrationKind): string | undefined {
  switch (kind) {
    case "earned_tag":
      return import.meta.env.VITE_REGISTRATION_EARNED_ASK_DEPOSIT_TOTAL
    case "standard":
      return import.meta.env.VITE_REGISTRATION_ASK_DEPOSIT_TOTAL
    default: {
      const unpriced: never = kind
      throw new Error(`no registration ask is defined for kind ${String(unpriced)}`)
    }
  }
}

/** What this site asks a registration of `kind` to deposit, in the token's base units. */
const askedTotal = (kind: RegistrationKind) =>
  bigintEnv(askOverride(kind), REGISTRATION_ASK_DEPOSIT_TOTAL[kind])

/**
 * What the standard deposit pays in fees: the signed fee (the sweep's) plus the portal's cut, in
 * the token's base units. `VITE_REGISTRATION_TAG_PRICE_TOTAL` overrides it per deployment.
 */
const TAG_PRICE_TOTAL = bigintEnv(
  import.meta.env.VITE_REGISTRATION_TAG_PRICE_TOTAL,
  6n * 10n ** 17n,
)

/** A base-units amount as dollars; the fee token is a dollar stablecoin. */
const dollars = (units: bigint) => `$${formatUnits(units, REGISTRATION_TOKEN_DECIMALS)}`

/** The deposit asked for as a dollar figure. Null when this build asks for no deposit. */
export function depositDollars(kind: RegistrationKind = "standard"): string | null {
  const total = askedTotal(kind)
  if (total <= 0n) return null
  return dollars(total)
}

/** The deposit asked for, with the fee token's symbol. Null when this build asks for no deposit. */
export function depositAmount(kind: RegistrationKind = "standard"): string | null {
  const total = askedTotal(kind)
  if (total <= 0n) return null
  return `${formatUnits(total, REGISTRATION_TOKEN_DECIMALS)} ${REGISTRATION_TOKEN_SYMBOL}`
}

/**
 * "$2 total · $0.6 fees + $1.4 opening balance", under the wallet CTA; null when this build asks
 * for no deposit. An earned tag names its total alone: it pays no fee above the sweep's.
 */
export function buyTagHelper(kind: RegistrationKind = "standard"): string | null {
  const total = askedTotal(kind)
  if (total <= 0n) return null
  if (kind !== "standard" || TAG_PRICE_TOTAL <= 0n || TAG_PRICE_TOTAL >= total) {
    return `${dollars(total)} total`
  }
  return `${dollars(total)} total · ${dollars(TAG_PRICE_TOTAL)} fees + ${dollars(
    total - TAG_PRICE_TOTAL,
  )} opening balance`
}
