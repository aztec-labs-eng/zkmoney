/**
 * What this build asks a registration to deposit: a build-time figure, read from Vite's env, else
 * core's constant. The quote rules take it, with core's `registrationFloor`, as their input.
 */
import { REGISTRATION_ASK_DEPOSIT_TOTAL, registrationFloor } from "@obsidion/core/constants"
import { WalletError } from "@obsidion/core/errors"
import type { RegistrationKind } from "@obsidion/core/types"
import { formatUnits, parseUnits } from "viem"
import type { AdmissionRules } from "@obsidion/wallet-features/registration/admission"
import type { AskRules } from "@obsidion/wallet-features/registration/registrationAsk"

function bigintEnv(raw: string | undefined, fallback: bigint): bigint {
  if (!raw) return fallback
  try {
    return BigInt(raw)
  } catch {
    return fallback
  }
}

/** A kind no branch here prices. Unreachable while every switch below stays exhaustive. */
function unpricedKind(kind: never): never {
  throw new WalletError("invariant", `no registration ask is defined for kind ${String(kind)}`)
}

/** Name of the env var that overrides one kind's asked total, for the misconfiguration report. */
function askOverrideName(kind: RegistrationKind): string {
  switch (kind) {
    case "earned_tag":
      return "VITE_REGISTRATION_EARNED_ASK_DEPOSIT_TOTAL"
    case "standard":
      return "VITE_REGISTRATION_ASK_DEPOSIT_TOTAL"
    default:
      return unpricedKind(kind)
  }
}

// Read as literals: Vite substitutes `import.meta.env.X` at build time, and a computed key is not
// substituted at all.
function askOverride(kind: RegistrationKind): string | undefined {
  switch (kind) {
    case "earned_tag":
      return import.meta.env.VITE_REGISTRATION_EARNED_ASK_DEPOSIT_TOTAL
    case "standard":
      return import.meta.env.VITE_REGISTRATION_ASK_DEPOSIT_TOTAL
    default:
      return unpricedKind(kind)
  }
}

/**
 * What a registration of `kind` is asked to deposit here, in base units:
 * `VITE_REGISTRATION_ASK_DEPOSIT_TOTAL` / `VITE_REGISTRATION_EARNED_ASK_DEPOSIT_TOTAL` else the
 * core constant. A build-time figure, so every prompt has it before any read lands.
 */
export function askedTotal(kind: RegistrationKind): bigint {
  return bigintEnv(askOverride(kind), REGISTRATION_ASK_DEPOSIT_TOTAL[kind])
}

/** The quote rules' input on this front: its build's asks and core's floor. */
export const askRules: AskRules = { askedTotal, askOverrideName, registrationFloor }

/** The admission rules' input on this front: the quote's, and viem's unit conversions. */
export const admissionRules: AdmissionRules = { ...askRules, parseUnits, formatUnits }
