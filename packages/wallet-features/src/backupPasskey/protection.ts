import type { QueryState } from "@obsidion/front-core/headless"
import type { AccountKeys } from "../flows/backupPasskey/accountKeys"

import {
  protectionLevel,
  type ProtectionFacts,
  type ProtectionLevel,
} from "../identity/protectionLevel"

export type ProtectionRecord = {
  backupEligible?: boolean
  securityKey?: boolean
  passkeySet?: readonly string[]
  backup?: unknown
}

export function recordProtection(record: ProtectionRecord): ProtectionFacts {
  const deviceBound =
    record.backupEligible !== undefined
      ? !record.backupEligible
      : record.securityKey === true || undefined
  const passkeys = Math.max(record.passkeySet?.length ?? 1, record.backup === undefined ? 1 : 2)
  return { passkeys, deviceBound }
}

type Facts = {
  level: ProtectionLevel
  passkeys: number
  securityKey: boolean
}

export type Protection = Facts &
  (
    | { row: "manager"; manager: string }
    | {
        row: "level"
        manager?: string
      }
  )

export function selectSecondKey(
  state: QueryState<AccountKeys | "unverified">,
): boolean | undefined {
  if (state.status !== "ready" || state.error !== undefined) return undefined
  return typeof state.value === "object" && state.value.authKeyCount > 1
}

export function selectProtection(
  record: ProtectionRecord | undefined,
  chain: { passkeys?: number; secondKey: boolean | undefined },
  manager: string | undefined,
): Protection | undefined {
  const facts = record && recordProtection(record)
  const recorded =
    facts && chain.secondKey !== undefined
      ? chain.secondKey
        ? Math.max(2, facts.passkeys)
        : facts.passkeys
      : undefined
  const passkeys = chain.passkeys ?? recorded
  if (passkeys === undefined || (!facts && passkeys < 2)) return undefined
  const level = protectionLevel({ passkeys, deviceBound: facts?.deviceBound ?? false })
  const shown: Facts = { level, passkeys, securityKey: record?.securityKey === true }
  if (level === "good" && manager) return { ...shown, row: "manager", manager }
  return { ...shown, row: "level", ...(manager && { manager }) }
}
