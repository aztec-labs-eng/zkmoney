/**
 * What a front's build asks a registration to deposit: its build-time figure for each kind, else
 * core's constant. The quote rules take it, with core's `registrationFloor`, as their input.
 */
import { REGISTRATION_ASK_DEPOSIT_TOTAL, registrationFloor } from "@obsidion/core/constants"
import { WalletError } from "@obsidion/core/errors"
import type { RegistrationKind } from "@obsidion/core/types"
import { formatUnits, parseUnits } from "viem"

/** One kind's build-time ask: the setting's name, for the misconfiguration report, and its value. */
export interface AskOverride {
  name: string
  read: () => string | undefined
}

function bigintSetting(raw: string | undefined, fallback: bigint): bigint {
  if (!raw) return fallback
  try {
    return BigInt(raw)
  } catch {
    return fallback
  }
}

/** The quote and admission rules over a front's build-time asks, one per kind. */
export function frontAskRules(overrides: Record<RegistrationKind, AskOverride>) {
  // The compiler forbids another kind; this stops a wire value that reached here uncoerced from
  // being priced as one it is not.
  const overrideOf = (kind: RegistrationKind): AskOverride => {
    if (!Object.hasOwn(overrides, kind))
      throw new WalletError("invariant", `no registration ask is defined for kind ${String(kind)}`)
    return overrides[kind]
  }
  /** What a registration of `kind` is asked to deposit, in base units. */
  const askedTotal = (kind: RegistrationKind): bigint =>
    bigintSetting(overrideOf(kind).read(), REGISTRATION_ASK_DEPOSIT_TOTAL[kind])
  const askRules = {
    askedTotal,
    askOverrideName: (kind: RegistrationKind) => overrideOf(kind).name,
    registrationFloor,
  }
  const admissionRules = { ...askRules, parseUnits, formatUnits }
  return { askedTotal, askRules, admissionRules }
}
