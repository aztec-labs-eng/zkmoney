// Pure state → surface mapping for the migration UI (banner / sheet / toast / cards) plus the
// automatic-redrive gate. The provider owns the state; these functions own the decisions.
import {
  MIGRATION_TERMINAL_PHASES,
  hasPublishableWork,
  type MigrationRecord,
} from "@obsidion/front-core"
import type { MigrationCtaState } from "@obsidion/front-core"

/** Phases the app actively works through (may present passkey prompts). */
export const MIGRATION_WORKING_PHASES: ReadonlySet<string> = new Set([
  "discovering",
  "exiting",
  "withdrawing",
  "reclaiming",
])

export type RedriveAction = "drive" | "park" | "none"

// The fund machine reports a declined passkey like any step failure; only the message
// distinguishes them. Known shapes: the prover's "authentication cancelled", WebAuthn
// NotAllowedError, ASAuthorizationError 1001 (userCanceled).
const SIGNATURE_CANCEL_PATTERN = /cancel|notallowederror|authorizationerror.*1001|aborted/i

/** A failed record whose error reads as a declined/cancelled signature, not a real failure. */
export function isSignatureCancel(error: string | undefined): boolean {
  return !!error && SIGNATURE_CANCEL_PATTERN.test(error)
}

/**
 * What an automatic redrive (cold-launch resume, foregrounding) may do. Signature-bearing phases
 * park behind "Confirm to finish" instead of popping a surprise passkey; `awaitingExecution`
 * auto-drives only while reconcile is read-only (no publishable work). No-op mid-run.
 */
export function redriveAction(record: MigrationRecord | null, running: boolean): RedriveAction {
  if (!record || running || MIGRATION_TERMINAL_PHASES.has(record.phase)) return "none"
  if (record.phase === "awaitingExecution") return hasPublishableWork(record) ? "park" : "drive"
  return "park"
}

export type MigrationBannerVariant = "upgrade-available" | "unknown-retry" | "address-pending"
export type MigrationSheetState = "prompt" | "signing"
export type MigrationToastState = "working" | "signing" | "confirm" | "finishing"
export type MigrationCardState = "success" | "failed"

export interface MigrationSurface {
  banner: MigrationBannerVariant | null
  sheet: MigrationSheetState | null
  toast: { state: MigrationToastState } | null
  card: MigrationCardState | null
}

export interface MigrationSurfaceInputs {
  cta: MigrationCtaState
  recordPhase: MigrationRecord["phase"] | null
  addressUpdate: "addressUpdatePrompt" | "updatingAddress" | "addressUpdatePending" | null
  /** A fresh start parked behind the address-binding step (no record yet). */
  parkedStart: boolean
  pendingContinue: boolean
  signing: boolean
}

export function deriveMigrationSurface(i: MigrationSurfaceInputs): MigrationSurface {
  const sheet: MigrationSheetState | null =
    i.addressUpdate === "updatingAddress"
      ? "signing"
      : i.addressUpdate === "addressUpdatePrompt" || i.parkedStart
        ? "prompt"
        : null

  const toast: MigrationSurface["toast"] = i.pendingContinue
    ? { state: "confirm" }
    : i.recordPhase && MIGRATION_WORKING_PHASES.has(i.recordPhase)
      ? { state: i.signing ? "signing" : "working" }
      : i.recordPhase === "awaitingExecution"
        ? { state: "finishing" }
        : null

  const card: MigrationCardState | null = sheet
    ? null
    : i.recordPhase === "done"
      ? "success"
      : i.recordPhase === "failed"
        ? "failed"
        : null

  let banner: MigrationBannerVariant | null = null
  if (!sheet && !i.parkedStart && i.recordPhase == null) {
    if (i.addressUpdate === "addressUpdatePending") banner = "address-pending"
    else if (i.addressUpdate == null) {
      if (i.cta === "has-migratable") banner = "upgrade-available"
      else if (i.cta === "unknown") banner = "unknown-retry"
    }
  }

  return { banner, sheet, toast, card }
}
