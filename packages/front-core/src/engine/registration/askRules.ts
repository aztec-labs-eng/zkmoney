import { REGISTRATION_ASK_DEPOSIT_TOTAL, registrationFloor } from "@obsidion/core/constants"
import { WalletError } from "@obsidion/core/errors"
import type { RegistrationKind } from "@obsidion/core/types"
import { formatUnits, parseUnits } from "viem"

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

export function frontAskRules(overrides: Record<RegistrationKind, AskOverride>) {
  const overrideOf = (kind: RegistrationKind): AskOverride => {
    if (!Object.hasOwn(overrides, kind))
      throw new WalletError("invariant", `no registration ask is defined for kind ${String(kind)}`)
    return overrides[kind]
  }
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
