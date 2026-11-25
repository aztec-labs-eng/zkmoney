import {
  protectionLevel,
  providerNameFor,
  recordProtection,
  type ProtectionLevel,
} from "@obsidion/passkey-web"
import type { BackupRecord } from "../../platform/auth/WebPasskeyIdentityMap"

type Facts = {
  level: ProtectionLevel
  passkeys: number
  /** The session passkey is on a security key. */
  securityKey: boolean
}

/**
 * The account's protection. `row` is how Settings' Passkeys row shows it: a synced passkey whose
 * manager this browser recorded names it under the label, any other level trails the row.
 */
export type Protection = Facts &
  (
    | { row: "manager"; manager: string }
    | {
        row: "level"
        /** The session passkey's manager, where this browser recorded it. */
        manager?: string
      }
  )

/**
 * The session account's protection, from this browser's record of its passkey and from the chain:
 * `passkeys` is the chain's count where the caller read it, `secondKey` that the chain lists a
 * second key. Undefined while neither tells.
 */
export function selectProtection(
  record: BackupRecord | undefined,
  chain: { passkeys?: number; secondKey: boolean },
): Protection | undefined {
  const facts = record && recordProtection(record)
  const passkeys =
    chain.passkeys ?? (facts && (chain.secondKey ? Math.max(2, facts.passkeys) : facts.passkeys))
  if (passkeys === undefined || (!facts && passkeys < 2)) return undefined
  const level = protectionLevel({ passkeys, deviceBound: facts?.deviceBound ?? false })
  const shown: Facts = { level, passkeys, securityKey: record?.securityKey === true }
  const manager = providerNameFor(record?.prfAaguid)
  if (level === "good" && manager) return { ...shown, row: "manager", manager }
  return { ...shown, row: "level", ...(manager && { manager }) }
}
