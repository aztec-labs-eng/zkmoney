/** The account's protection, as Settings' Passkeys row and the Passkeys sheet's card show it. */
import type { QueryState } from "@obsidion/front-core/headless"
import type { AccountKeys } from "../flows/backupPasskey/accountKeys"

/** How well an account survives losing a passkey. */
export type ProtectionLevel = "poor" | "good" | "excellent"

export type ProtectionFacts = {
  /** The passkeys installed on the account. */
  passkeys: number
  /** The sign-up passkey lives on one device: its backup-eligible flag is false. */
  deviceBound: boolean
}

/** A second passkey is excellent; one passkey is good where it syncs and poor on one device. */
export const protectionLevel = ({ passkeys, deviceBound }: ProtectionFacts): ProtectionLevel =>
  passkeys > 1 ? "excellent" : deviceBound ? "poor" : "good"

/** What a browser's record of a passkey keeps of its account's protection. */
export type ProtectionRecord = {
  backupEligible?: boolean
  securityKey?: boolean
  passkeySet?: readonly string[]
  backup?: unknown
}

/**
 * The facts a browser's record of a passkey gives: the passkeys the account had when the browser
 * last wrote it, and whether the passkey lives on one device. A record written before the
 * backup-eligible flag was kept counts as one device only when its creation was judged a security
 * key.
 */
export function recordProtection(record: ProtectionRecord): ProtectionFacts {
  const deviceBound =
    record.backupEligible === undefined ? record.securityKey === true : !record.backupEligible
  const passkeys = Math.max(record.passkeySet?.length ?? 1, record.backup === undefined ? 1 : 2)
  return { passkeys, deviceBound }
}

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
 * second key, undefined while it has not told. `manager` is the session passkey's manager where
 * this browser recorded it. Undefined while the chain does not tell.
 */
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
