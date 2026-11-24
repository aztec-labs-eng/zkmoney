import { DEFAULT_DECIMALS } from "@obsidion/core/constants"
import type { BalanceView, StoredRecoveryMetadata } from "@obsidion/front-core/headless"
import type { AddStep } from "../flows/backupPasskey/backupScreen"

/** What the device's identity map recorded for the session's passkey, as the nudges read it. */
type PasskeyRecord = Pick<
  StoredRecoveryMetadata,
  "backupEligible" | "securityKey" | "backup" | "passkeySet"
>

/**
 * Whether a record's passkey lives on one device: its backup-eligible flag is false. A record
 * written before the flag was kept counts when the creation driver judged it a security key; any
 * other waits for its next prompt here.
 */
function deviceBound(record: PasskeyRecord): boolean {
  if (record.backupEligible !== undefined) return !record.backupEligible
  return record.securityKey === true
}

/** Whether this browser last wrote the record's account with a second passkey. */
const hasBackup = (record: PasskeyRecord) =>
  record.backup !== undefined || (record.passkeySet?.length ?? 1) > 1

const DOLLAR = 10n ** BigInt(DEFAULT_DECIMALS)

/**
 * The balance threshold Main's balance has reached, atomic; undefined below the first. Home's
 * balance card shows at $100 and, once put off, again at each tenfold step. Only Main's last read
 * balance counts: not Savings, nor funds still arriving.
 */
export function balanceThreshold(main: bigint): bigint | undefined {
  let threshold = 100n * DOLLAR
  if (main < threshold) return undefined
  while (main >= threshold * 10n) threshold *= 10n
  return threshold
}

/** Main Account's balance once the session knows it. */
export const mainBalance = ({ known, main }: BalanceView) =>
  known ? main?.atomic ?? 0n : undefined

export type BackupNudgeFacts = {
  /** The session has the add: the build offers it, to an account. */
  enabled: boolean
  /** The session passkey's record. */
  record: PasskeyRecord | undefined
  /** A read of this device's saved backup adds found none; one in progress has its own lines. */
  noAddSaved: boolean
  /** The chain lists a second key, as after a backup added on a browser other than this one. */
  backupOnChain: boolean
}

/** A one-passkey account's nudge: its passkey lives on one device, or the account has one key. */
export type BackupNudge = "oneDevice" | "oneKey"

/** A one-passkey account's classification, until a backup exists. */
export function backupNudge(facts: BackupNudgeFacts): BackupNudge | undefined {
  const { enabled, record, noAddSaved, backupOnChain } = facts
  if (!enabled || backupOnChain || !noAddSaved || !record || hasBackup(record)) return undefined
  return deviceBound(record) ? "oneDevice" : "oneKey"
}

export type HomeNudgeFacts = BackupNudgeFacts & {
  /** Main's last read balance; undefined until it is known. */
  balance: bigint | undefined
  /** A withdrawal or Savings move under way, or not read yet, which the add waits for. */
  busy: boolean
  /** From the account's `BackupNudges`. */
  putOffAt: bigint | null | "unread"
  hiddenForSession: boolean
  /** The saved add's step, while it is on its tracker. */
  add: AddStep | undefined
  /** A move of the funds at the earlier address stopped early and can go on. */
  moveUnfinished: boolean
}

/**
 * Home's card: a saved add's step, finish a move from the earlier address, a passkey on one
 * device, or a balance threshold reached.
 */
export type HomeNudge =
  | AddStep
  | { kind: "moveFunds" }
  | { kind: "oneDevice" }
  | { kind: "oneKey"; threshold: bigint }

export function homeNudge(facts: HomeNudgeFacts): HomeNudge | undefined {
  if (facts.enabled && facts.add) return facts.add
  // Account history moves funds in every build, the add's flag or not.
  if (facts.moveUnfinished) return { kind: "moveFunds" }
  const nudge = backupNudge(facts)
  const { balance, putOffAt } = facts
  if (!nudge || balance === undefined) return undefined
  // Once Main holds funds, every session.
  if (nudge === "oneDevice")
    return balance > 0n && !facts.hiddenForSession ? { kind: "oneDevice" } : undefined
  const threshold = balanceThreshold(balance)
  if (threshold === undefined || facts.busy || putOffAt === "unread") return undefined
  return putOffAt === null || threshold > putOffAt ? { kind: "oneKey", threshold } : undefined
}
