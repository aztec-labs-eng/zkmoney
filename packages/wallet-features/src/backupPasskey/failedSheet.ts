import { WalletError } from "@obsidion/core/errors"
import type { BackupStep } from "../flows/backupPasskey/backupFailure"
import type { BackupScreen } from "../flows/backupPasskey/backupScreen"

export type SheetMove =
  | "retry"
  | "phone"
  | "back"
  | "cancel"
  | "keys"
  | "check"
  | "report"
  | "close"

export type SheetKind =
  | "closed"
  | "refused"
  | "changed"
  | "failed"
  | "fees"
  | "damaged"
  | "mismatch"

interface FailedSheet {
  kind: SheetKind
  primary?: SheetMove
  secondary?: SheetMove
}

const backupRefusalKind = (error: unknown): string | undefined =>
  error instanceof WalletError && error.code === "passkey.backupRefused"
    ? error.data?.kind
    : undefined

const RETRIED: ReadonlySet<BackupStep> = new Set(["add", "approve", "fund"])

export const placeUnder = (under?: BackupScreen) =>
  under?.id === "place" || under?.id === "keys" ? under.place : undefined

export function failedSheet({
  failure,
  under,
  canCancel,
}: Extract<BackupScreen, { id: "failed" }>): FailedSheet {
  const { kind, step, error } = failure
  const retry = step && RETRIED.has(step) ? "retry" : undefined
  const back = step === "add" ? "back" : canCancel ? "cancel" : undefined
  switch (kind) {
    case "declined":
      return { kind: "closed", primary: retry, secondary: back }
    case "refused": {
      const place = placeUnder(under)
      if (backupRefusalKind(error) === "same-manager")
        return place
          ? { kind: "refused", primary: "back", secondary: "close" }
          : { kind: "refused", secondary: "close" }
      const phone =
        backupRefusalKind(error) === "key-no-prf" &&
        place?.selected !== "phone" &&
        place?.options.some((option) => option.id === "phone")
      return { kind: "refused", primary: phone ? "phone" : retry, secondary: back }
    }
    case "credential-too-long":
      return { kind: "refused", primary: back }
    case "changed":
      return { kind: "changed", primary: "keys" }
    case "route":
      return { kind: "fees", primary: "check", secondary: back }
    case "corrupt":
      return { kind: "damaged", primary: back }
    default:
      return error instanceof WalletError && error.code === "passkey.signerKeyMismatch"
        ? { kind: "mismatch", primary: back, secondary: "report" }
        : { kind: "failed", primary: retry, secondary: "report" }
  }
}
