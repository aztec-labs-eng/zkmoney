import {
  protectionLevel,
  providerNameFor,
  recordProtection,
  type ProtectionLevel,
} from "@obsidion/passkey-web"
import type { QueryState } from "@obsidion/front-core"
import type { AccountKeys } from "@obsidion/wallet-features/flows/backupPasskey/accountKeys"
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
 * Whether the account's key read lists a second key: undefined while the read is out with no value
 * yet, or when its last load failed, so the chain has not told.
 */
export function selectSecondKey(
  state: QueryState<AccountKeys | "unverified">,
): boolean | undefined {
  if (state.status !== "ready" || state.error !== undefined) return undefined
  return typeof state.value === "object" && state.value.authKeyCount > 1
}

/**
 * The session account's protection, from this browser's record of its passkey and from the chain:
 * `passkeys` is the chain's count where the caller read it, `secondKey` whether the chain lists a
 * second key, undefined while it has not told. Undefined while the chain does not tell.
 */
export function selectProtection(
  record: BackupRecord | undefined,
  chain: { passkeys?: number; secondKey: boolean | undefined },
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
  const manager = providerNameFor(record?.prfAaguid)
  if (level === "good" && manager) return { ...shown, row: "manager", manager }
  return { ...shown, row: "level", ...(manager && { manager }) }
}
