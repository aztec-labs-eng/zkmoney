/**
 * useMigrationFlow — STAGED, UNVERIFIED (needs a simulator/device build).
 *
 * Context surface for the resumable v4→v5 migration, mirroring `useRefundFlow`.
 * The state-machine logic (`advanceMigration`) and its safety invariants
 * (resume-across-kill, submit-attempt-before-terminal-reconcile, no-portal/recipient) live
 * in front-core and are unit-tested; this is the React binding.
 */
import { createContext, useContext } from "react"
import type { MigrationPhase } from "@obsidion/front-core"
import type { MigrationSurface } from "./migrationSurface"

/**
 * The migration phase, plus provider-local sub-states for the registry address-update that rides
 * the same overlay and runs BEFORE the fund machine (the exit's SIPA recipients bind to the
 * record's l2Address): `addressUpdatePrompt` (explainer before the passkey signature),
 * `updatingAddress` (in-flight, prompting the passkey) and `addressUpdatePending` (the update
 * failed/was dismissed — the affordance shows Retry).
 */
export type MigrationFlowPhase =
  | MigrationPhase
  | "idle"
  | "addressUpdatePrompt"
  | "updatingAddress"
  | "addressUpdatePending"

export interface MigrationFlowValue {
  /** Current migration phase (`idle` = nothing in flight). */
  phase: MigrationFlowPhase
  /** Exited amount for the active/last migration (display), or "". */
  amount: string
  /** Withdrawal operations broadcast so far — one per exit-proof batch the user signs. */
  operationCount: number
  /** Total operations this exit will broadcast (0 until exiting completes) — the x-of-n denominator. */
  plannedOperations: number
  /** Deposits that could not be exited (visible on a done record). */
  residualCount: number
  /** Failure message when phase === "failed". */
  error: string
  /** Which UI element owns each migration state — see `deriveMigrationSurface`. */
  surface: MigrationSurface
  /** Continue a run parked behind the toast's "Confirm to finish" state. */
  continueRun: () => void
  /** Re-probe detection (the `unknown-retry` banner's "try again"). */
  recheck: () => void
  /** Start (or, if a persisted record exists, resume) the migration. */
  startMigration: () => void
  /** Retry a failed migration from its persisted phase. */
  retry: () => void
  /** Dismiss a done/failed prompt (leaves persisted state for reappearance). */
  dismiss: () => void
}

export const MigrationFlowContext = createContext<MigrationFlowValue | null>(null)

/** Read the migration-flow state + actions. Throws outside `MigrationFlowProvider`. */
export function useMigrationFlow(): MigrationFlowValue {
  const ctx = useContext(MigrationFlowContext)
  if (!ctx) throw new Error("useMigrationFlow must be used within a MigrationFlowProvider")
  return ctx
}
