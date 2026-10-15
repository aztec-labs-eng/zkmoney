/**
 * Registration deposit terms shown on the "Deposit for instant access" row (registration-fee.md
 * Campaign). This standalone site cannot read the chain, so it quotes what the wallet asks every
 * registration to deposit: a build-time constant per kind. `VITE_REGISTRATION_ASK_DEPOSIT_TOTAL`
 * and `VITE_REGISTRATION_EARNED_ASK_DEPOSIT_TOTAL` override it per deployment.
 */

import {
  REGISTRATION_ASK_DEPOSIT_TOTAL,
  REGISTRATION_SCHEDULE_DEFAULTS,
} from "@obsidion/core/constants"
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
 * What the standard deposit pays for the tag: the signed fee less the sweep fee, in the token's
 * base units. `VITE_REGISTRATION_TAG_PRICE_TOTAL` overrides it per deployment.
 */
const tagPrice = () =>
  bigintEnv(
    import.meta.env.VITE_REGISTRATION_TAG_PRICE_TOTAL,
    REGISTRATION_SCHEDULE_DEFAULTS.standard.fee - REGISTRATION_SCHEDULE_DEFAULTS.earned_tag.fee,
  )

/**
 * What every registration pays the network: the sweep fee plus the portal's cut, in the token's
 * base units. `VITE_REGISTRATION_NETWORK_FEES_TOTAL` overrides it per deployment.
 */
const networkFees = () =>
  bigintEnv(import.meta.env.VITE_REGISTRATION_NETWORK_FEES_TOTAL, 6n * 10n ** 17n)

/** A base-units amount as dollars, with cents only when present; the token is a dollar coin. */
const dollars = (units: bigint) => {
  const whole = formatUnits(units, REGISTRATION_TOKEN_DECIMALS)
  return whole.includes(".") ? `$${Number(whole).toFixed(2)}` : `$${whole}`
}

/**
 * The deposit asked for as a dollar figure, rounded up to the cent so it never reads below the
 * amount asked. Null when this build asks for no deposit.
 */
export function depositDollars(kind: RegistrationKind = "standard"): string | null {
  const total = askedTotal(kind)
  if (total <= 0n) return null
  const cent = 10n ** BigInt(REGISTRATION_TOKEN_DECIMALS - 2)
  return dollars(((total + cent - 1n) / cent) * cent)
}

/** The deposit asked for, with the fee token's symbol. Null when this build asks for no deposit. */
export function depositAmount(kind: RegistrationKind = "standard"): string | null {
  const total = askedTotal(kind)
  if (total <= 0n) return null
  return `${formatUnits(total, REGISTRATION_TOKEN_DECIMALS)} ${REGISTRATION_TOKEN_SYMBOL}`
}

/**
 * "$5 total · $3.75 tag + $0.60 fees + $0.65 opening balance", under the Buy CTA; null when this
 * build asks for no deposit. An earned tag names its total alone: its tag price is waived.
 */
export function buyTagHelper(kind: RegistrationKind = "standard"): string | null {
  const total = askedTotal(kind)
  if (total <= 0n) return null
  const tag = tagPrice()
  const network = networkFees()
  const opening = total - tag - network
  if (kind !== "standard" || tag <= 0n || opening <= 0n) {
    return `${dollars(total)} total`
  }
  const fees = network > 0n ? ` + ${dollars(network)} fees` : ""
  return `${dollars(total)} total · ${dollars(tag)} tag${fees} + ${dollars(
    opening,
  )} opening balance`
}
