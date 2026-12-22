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

export const passkeyLeftover = (error: unknown): error is WalletError =>
  error instanceof WalletError && error.code === "backupPasskey.passkeyLeftover"

export type BackupFailureKind =
  | "declined"
  | "refused"
  | "credential-too-long"
  | "changed"
  | "first-passkey"
  | "route-not-live"
  | "route"
  | "corrupt"
  | "funding-open"
  | "not-cancellable"
  | "deposit-read"
  | "upgrade"
  | "savings-moving"
  | "savings-unread"
  | "unknown"

export type BackupStep =
  | "add"
  | "approve"
  | "fund"
  | "move"
  | "cancel"
  | "recover"
  | "finish"
  | "resume"

export type Charged = "nothing" | "funding"

export type FailureScreen = "failed" | "unavailable" | "firstPasskey" | "inline" | "entry"

export interface BackupFailure {
  kind: BackupFailureKind
  step?: BackupStep
  charged: Charged
  leftover: boolean
  error?: unknown
}

export type FailurePasskey = Pick<PasskeyPolicy, "isCancelled" | "written">

const OPENING: ReadonlySet<BackupStep> = new Set(["add", "approve", "fund"])

const SCREENS: Record<BackupFailureKind, (step: BackupStep, charged: Charged) => FailureScreen> = {
  "declined": (step) => (step === "add" || step === "fund" ? "failed" : "inline"),
  "refused": () => "failed",
  "credential-too-long": () => "failed",
  "changed": (step) => (step === "resume" ? "inline" : "failed"),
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

export const charged = (record: BackupRotationRecord | undefined, ops: OperationIndex): Charged =>
  record &&
  (fundingInFlight(record, ops) || record.fundings.some((f) => fundingState(f, ops) === "swept"))
    ? "funding"
    : "nothing"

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

export const stateFailure = (
  kind: "changed" | "route" | "corrupt",
  spent: Charged,
): BackupFailure => ({ kind, charged: spent, leftover: false })

export const failureScreen = (failure: BackupFailure): FailureScreen =>
  failure.step ? SCREENS[failure.kind](failure.step, failure.charged) : "failed"

export function warnFailure(what: string, error: unknown): void {
  if (passkeyLeftover(error)) return warnFailure(`${what} after creation`, error.cause)
  const name = error instanceof Error ? error.name : typeof error
  const code = error instanceof WalletError ? ` ${error.code}` : ""
  console.warn(`[backup-passkey] ${what}: ${name}${code}`)
}

const LINES: Partial<Record<BackupFailureKind, string>> = {
  "route-not-live": panelCopy.routeNotLive,
  "credential-too-long": panelCopy.credentialIdTooLong,
  "funding-open": panelCopy.fundingOnItsWay,
  "not-cancellable": panelCopy.notCancellable,
  "declined": panelCopy.declined,
  "savings-moving": panelCopy.savingsMoving,
}

export function failureLine(failure: BackupFailure): string {
  const { error } = failure
  const cause = passkeyLeftover(error) ? error.cause : error
  const refused = cause instanceof WalletError && cause.code === "passkey.backupRefused"
  const line = refused
    ? errorCopy(cause) ?? errorCatalog.unknown.words
    : cause instanceof WalletError && cause.code === "recovery.depositUnread"
    ? errorCopy(cause.cause) ?? errorCatalog.unknown.words
    : LINES[failure.kind] ?? panelCopy.unverifiable
  if (!failure.leftover || (refused && errorCopy(cause, "cleanup") !== undefined)) return line
  return `${/[.!?…]$/.test(line) ? line : `${line}.`} ${panelCopy.leftoverPasskey}`
}
