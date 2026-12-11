import { WalletError } from "@obsidion/core/errors"
import {
  fundingInFlight,
  fundingState,
  type OperationIndex,
  type BackupRotationRecord,
  type PasskeyPolicy,
} from "@obsidion/front-core/headless"
import {
  AccountRecordMismatchError,
  BackupCredentialIdLengthError,
  BackupSetConflictError,
  RotationRouteNotLiveError,
} from "@obsidion/sdk"
import { errorCatalog, errorCopy } from "../../errorCatalog"
import { panelCopy } from "../../backupPasskey/backupPasskeyCopy"

/**
 * Whether the add failed after the passkey was created, so a passkey the account never lists stays
 * on the device. `cause` is what failed.
 */
export const passkeyLeftover = (error: unknown): error is WalletError =>
  error instanceof WalletError && error.code === "backupPasskey.passkeyLeftover"

/** What went wrong, in the terms the screens word it in. */
export type BackupFailureKind =
  /** The passkey prompt was closed or timed out. */
  | "declined"
  /** The new passkey can't be a backup: the device refused it. */
  | "refused"
  /** The device minted a credential id longer than the account can store. */
  | "credential-too-long"
  /** Another device changed the account's keys or record. */
  | "changed"
  /** An add this device cancelled after approving it ran after all: the account lists its key. */
  | "added-after-all"
  /** Only the account's first passkey can sign the step. */
  | "first-passkey"
  /** The network has no route that adds a backup. */
  | "route-not-live"
  /** The sweep that runs the change would not run; the attempt is parked on it. */
  | "route"
  /** The attempt's record is damaged. */
  | "corrupt"
  | "funding-open"
  | "not-cancellable"
  | "deposit-read"
  /** An upgrade run has yet to finish; the entry's upgrade row says so. */
  | "upgrade"
  /** A Savings move has yet to land; the switch to the two-key account waits for it. */
  | "savings-moving"
  /** The device has yet to read the account's Savings moves; the step's screen shows meanwhile. */
  | "savings-unread"
  | "unknown"

/** The step whose failure it is; `resume` is the driver's own run. */
export type BackupStep =
  | "add"
  | "approve"
  | "fund"
  | "move"
  | "cancel"
  | "recover"
  | "finish"
  | "resume"

/** Whether the attempt has taken the user's funds: nothing before the funding is sent. */
export type Charged = "nothing" | "funding"

/**
 * Where a failure shows: its own sheet, the network's or the first passkey's sheet, a line on the
 * screen it happened on, or that screen alone, which already says what holds the step.
 */
export type FailureScreen = "failed" | "unavailable" | "firstPasskey" | "inline" | "entry"

export interface BackupFailure {
  kind: BackupFailureKind
  /** Undefined for a failure the record's state is, rather than an error. */
  step?: BackupStep
  charged: Charged
  /** A passkey was saved on the device before the failure; the account never lists it. */
  leftover: boolean
  error?: unknown
}

/** The front's passkey reads a step's failure is classified by. */
export type FailurePasskey = Pick<PasskeyPolicy, "isCancelled" | "written">

/** The steps that open an attempt or take its funds; an unknown failure before paying ends them. */
const OPENING: ReadonlySet<BackupStep> = new Set(["add", "approve", "fund"])

/** The error table: each kind's screen, by the step it failed in and what it had charged. */
const SCREENS: Record<BackupFailureKind, (step: BackupStep, charged: Charged) => FailureScreen> = {
  "declined": (step) => (step === "add" || step === "fund" ? "failed" : "inline"),
  "refused": () => "failed",
  "credential-too-long": () => "failed",
  "changed": (step) => (step === "resume" ? "inline" : "failed"),
  "added-after-all": (step) => (step === "resume" ? "inline" : "failed"),
  "first-passkey": () => "firstPasskey",
  "route-not-live": (step) => (step === "resume" ? "inline" : "unavailable"),
  "route": () => "failed",
  "corrupt": () => "failed",
  "funding-open": () => "inline",
  "not-cancellable": () => "inline",
  "deposit-read": () => "inline",
  "upgrade": () => "entry",
  "savings-moving": () => "inline",
  "savings-unread": () => "entry",
  "unknown": (step, charged) => (charged === "nothing" && OPENING.has(step) ? "failed" : "inline"),
}

/** A funding that may still land, or one already swept, as `ops` joins it: money left the balance. */
export const charged = (record: BackupRotationRecord | undefined, ops: OperationIndex): Charged =>
  record &&
  (fundingInFlight(record, ops) || record.fundings.some((f) => fundingState(f, ops) === "swept"))
    ? "funding"
    : "nothing"

/** Whether `test` holds for `error`; an error whose fields throw when read is still a failure. */
function holds(test: (error: unknown) => boolean, error: unknown): boolean {
  try {
    return test(error)
  } catch {
    return false
  }
}

function kindOf(error: unknown, passkey: FailurePasskey): BackupFailureKind {
  if (passkeyLeftover(error)) return kindOf(error.cause, passkey)
  if (error instanceof WalletError && error.code === "recovery.depositUnread") return "deposit-read"
  if (error instanceof RotationRouteNotLiveError) return "route-not-live"
  if (error instanceof BackupCredentialIdLengthError) return "credential-too-long"
  if (error instanceof WalletError && error.code === "passkey.backupRefused") return "refused"
  if (error instanceof AccountRecordMismatchError || error instanceof BackupSetConflictError)
    return "changed"
  if (
    error instanceof WalletError &&
    (error.code === "account.firstPasskeyRequired" ||
      error.code === "backupPasskey.firstPasskeyRequired")
  )
    return "first-passkey"
  if (error instanceof WalletError && error.code === "backupPasskey.upgradeUnfinished")
    return "upgrade"
  if (error instanceof WalletError && error.code === "backupPasskey.fundingOpen")
    return "funding-open"
  if (error instanceof WalletError && error.code === "backupPasskey.savingsMoving")
    return "savings-moving"
  if (error instanceof WalletError && error.code === "backupPasskey.savingsUnread")
    return "savings-unread"
  if (error instanceof WalletError && error.code === "backupPasskey.notCancellable")
    return "not-cancellable"
  return holds(passkey.isCancelled, error) ? "declined" : "unknown"
}

function written(error: unknown, passkey: FailurePasskey): boolean {
  return passkeyLeftover(error) || holds(passkey.written, error)
}

/** A step's failure, classified by the front's passkey reads, over the record it ran on. */
export function backupFailure(
  error: unknown,
  step: BackupStep,
  passkey: FailurePasskey,
  spent: Charged = "nothing",
): BackupFailure {
  return {
    kind: kindOf(error, passkey),
    step,
    charged: spent,
    leftover: written(error, passkey),
    error,
  }
}

/** A failure the record's state is: a conflict, a parked route, a damaged record. */
export const stateFailure = (
  kind: "changed" | "route" | "corrupt",
  spent: Charged,
): BackupFailure => ({ kind, charged: spent, leftover: false })

/** Where `failure` shows; a state failure is always its own sheet. */
export const failureScreen = (failure: BackupFailure): FailureScreen =>
  failure.step ? SCREENS[failure.kind](failure.step, failure.charged) : "failed"

/**
 * Logs a failure by its name and, for a `WalletError`, its code. No message, cause or field reaches
 * the console: the driver's and the flow's errors are not a secrecy boundary.
 */
export function warnFailure(what: string, error: unknown): void {
  if (passkeyLeftover(error)) return warnFailure(`${what} after creation`, error.cause)
  const name = error instanceof Error ? error.name : typeof error
  const code = error instanceof WalletError ? ` ${error.code}` : ""
  console.warn(`[backup-passkey] ${what}: ${name}${code}`)
}

/** The line each kind shows; the rest read as a check that could not finish. */
const LINES: Partial<Record<BackupFailureKind, string>> = {
  "route-not-live": panelCopy.routeNotLive,
  "credential-too-long": panelCopy.credentialIdTooLong,
  "funding-open": panelCopy.fundingOnItsWay,
  "not-cancellable": panelCopy.notCancellable,
  "declined": panelCopy.declined,
  "savings-moving": panelCopy.savingsMoving,
}

/**
 * What a failure says, in the user's terms, with the leftover line once when it left a passkey,
 * unless a refusal already says where to remove it.
 */
export function failureLine(failure: BackupFailure): string {
  const { error } = failure
  const cause = passkeyLeftover(error) ? error.cause : error
  const refused = cause instanceof WalletError && cause.code === "passkey.backupRefused"
  // A refusal's and a deposit read's own words are written for the user.
  const line = refused
    ? errorCopy(cause) ?? errorCatalog.unknown.words
    : cause instanceof WalletError && cause.code === "recovery.depositUnread"
    ? errorCopy(cause.cause) ?? errorCatalog.unknown.words
    : LINES[failure.kind] ?? panelCopy.unverifiable
  if (!failure.leftover || (refused && errorCopy(cause, "cleanup") !== undefined)) return line
  return `${/[.!?…]$/.test(line) ? line : `${line}.`} ${panelCopy.leftoverPasskey}`
}
