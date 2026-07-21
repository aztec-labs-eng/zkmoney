// The resumable migration state machine. A v4→v5 migration spans minutes of L1
// legs across a kill-able app, so the flow is a persisted phase machine that
// survives backgrounding/kill and resumes where it left off — the durable
// pattern is the bridge WithdrawalTrackingService + WithdrawalStorage, which
// production backs with the same RecordStorage kernel (inject `persist` with a
// RecordStorage-backed store; tests inject a fake).
//
// Two safety rules the driver enforces:
//   1. The persisted record NEVER holds portal / recipient / L1 asset. Those are
//      re-derived from chain by the injected steps on every run, so a stale or
//      tampered persisted blob cannot misdirect funds.
//   2. Idempotent L1 — the only non-idempotent leg (the L1 withdrawal submit) is
//      guarded by a chain reconcile: on resume, if the withdrawal already landed,
//      the submit is skipped, so a kill mid-broadcast can't double-spend.

export type MigrationPhase =
  | "discovering" // detect the frozen balance; nothing submitted yet
  | "exiting" // build the escape-door proof (read-only until submit — safe to re-run)
  | "withdrawing" // submit the exit to L1 (non-idempotent — reconcile-guarded)
  | "reclaiming" // deposit the released ERC20 into the canonical portal + claim
  | "done" // terminal — funds live on the canonical generation
  | "failed" // terminal — a step threw; safe to retry from the persisted phase

export const MIGRATION_TERMINAL_PHASES: ReadonlySet<MigrationPhase> = new Set(["done", "failed"])

/** Non-benign deposit failures tolerated per deposit key before it converts to a residual. */
export const MAX_DEPOSIT_ATTEMPTS = 3

/** A deposit that could not be exited, named on the record (done-with-residual, never log-only). */
export interface MigrationResidual {
  sipaAddress: string
  reason: string
}

/**
 * A step failure that must also patch the persisted record (e.g. incremented deposit
 * attempt counts) — `advanceMigration` merges `recordPatch` into the failed record.
 */
export class MigrationStepError extends Error {
  readonly recordPatch?: Pick<MigrationRecord, "depositAttempts" | "residuals">

  constructor(
    message: string,
    recordPatch?: Pick<MigrationRecord, "depositAttempts" | "residuals">,
  ) {
    super(message)
    this.name = "MigrationStepError"
    this.recordPatch = recordPatch
  }
}

/**
 * Persisted migration progress. Deliberately carries only non-security-critical
 * markers — portal / recipient / L1 asset are absent by design.
 */
export interface MigrationRecord {
  /** Stable persistence key, minted when the migration starts. */
  localId: string
  /** The frozen generation being migrated (its rollup version). */
  rollupVersion: number
  phase: MigrationPhase
  /** Exited amount, decimal string (set once exiting completes). */
  amount?: string
  /** The frozen chain's freeze block (set once exiting completes). */
  freezeBlock?: number
  /** L1 broadcast reference for the withdrawal — the idempotency marker. */
  exitTxRef?: string
  /** Failure message when phase === "failed". */
  error?: string
  /** The phase that threw (set alongside phase === "failed") — where retry resumes. */
  failedFrom?: MigrationPhase
  /** Named unrecoverable deposit residuals — visible on a done record. */
  residuals?: MigrationResidual[]
  /** Per-deposit-key non-benign failure counts — the bounded-attempts escape. */
  depositAttempts?: Record<string, number>
  startTime: number
  phaseEnteredAt: number
  endTime?: number
}

/**
 * The chain-driven step surface. Every fund-routing value (portal, recipient,
 * L1 asset) is sourced inside these steps from chain / host-held state — never
 * passed in via the persisted record. The steps wrap MigrationService:
 * `buildExit` = enumerate + ensurePortalFrozen + exitFrozenGeneration;
 * `submitWithdrawal` = submitExitToL1; `reclaim` = reclaimDeposit; the
 * `*Landed` reconcilers read chain state for the resume path.
 */
export interface MigrationSteps {
  /** Build the escape-door proof; returns the aggregate plus any residual/attempt state. Read-only vs L1. */
  buildExit(record: MigrationRecord): Promise<{
    amount: string
    freezeBlock: number
    residuals?: MigrationResidual[]
    depositAttempts?: Record<string, number>
  }>
  /** Chain check: has the L1 withdrawal for this record already landed? */
  withdrawalLanded(record: MigrationRecord): Promise<boolean>
  /** Broadcast the exit to L1; returns the tx reference. Non-idempotent. */
  submitWithdrawal(record: MigrationRecord): Promise<{ exitTxRef: string }>
  /** Chain check: has the reclaim (canonical deposit + claim) already landed? */
  reclaimed(record: MigrationRecord): Promise<boolean>
  /** Deposit the released ERC20 into the canonical portal and claim it. */
  reclaim(record: MigrationRecord): Promise<void>
}

/** Persist the record after each transition (production: a RecordStorage-backed store). */
export type PersistMigration = (record: MigrationRecord) => Promise<void>

/** Fresh record at the start of a migration. `now` is injected for determinism. */
export function newMigrationRecord(
  localId: string,
  rollupVersion: number,
  now: number,
): MigrationRecord {
  return { localId, rollupVersion, phase: "discovering", startTime: now, phaseEnteredAt: now }
}

async function enter(
  record: MigrationRecord,
  phase: MigrationPhase,
  persist: PersistMigration,
  now: number,
): Promise<MigrationRecord> {
  const next: MigrationRecord = {
    ...record,
    phase,
    phaseEnteredAt: now,
    ...(MIGRATION_TERMINAL_PHASES.has(phase) && record.endTime == null ? { endTime: now } : {}),
  }
  await persist(next)
  return next
}

/**
 * Drive a migration from its current phase to a terminal one, persisting each
 * transition. Safe to call again after a crash with the persisted record — it
 * resumes at the stored phase, reconciling the L1 legs against chain rather than
 * re-running them blindly. Never throws on a step failure: a throw terminalizes
 * to `failed` (with the message) so the caller can retry from the persisted phase.
 */
/** A failed record rewound to the phase that threw, ready to drive again. */
export function retryMigrationRecord(record: MigrationRecord): MigrationRecord {
  const { error: _error, failedFrom: _failedFrom, endTime: _endTime, ...rest } = record
  return { ...rest, phase: record.failedFrom ?? "discovering" }
}

export async function advanceMigration(
  record: MigrationRecord,
  steps: MigrationSteps,
  persist: PersistMigration,
  clock: () => number = Date.now,
): Promise<MigrationRecord> {
  let r = record
  try {
    while (!MIGRATION_TERMINAL_PHASES.has(r.phase)) {
      switch (r.phase) {
        case "discovering":
          r = await enter(r, "exiting", persist, clock())
          break
        case "exiting": {
          // Read-only vs L1 until submit — re-running after a kill here is safe.
          const { amount, freezeBlock, residuals, depositAttempts } = await steps.buildExit(r)
          r = await enter(
            {
              ...r,
              amount,
              freezeBlock,
              ...(residuals ? { residuals } : {}),
              ...(depositAttempts ? { depositAttempts } : {}),
            },
            "withdrawing",
            persist,
            clock(),
          )
          break
        }
        case "withdrawing": {
          // Reconcile before the only non-idempotent leg: if a prior broadcast
          // already landed (kill mid-submit), never submit again.
          if (!(await steps.withdrawalLanded(r))) {
            const { exitTxRef } = await steps.submitWithdrawal(r)
            r = { ...r, exitTxRef }
          }
          r = await enter(r, "reclaiming", persist, clock())
          break
        }
        case "reclaiming": {
          if (!(await steps.reclaimed(r))) await steps.reclaim(r)
          r = await enter(r, "done", persist, clock())
          break
        }
      }
    }
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err)
    const patch = err instanceof MigrationStepError ? err.recordPatch : undefined
    r = await enter(
      { ...r, ...patch, error: message, failedFrom: r.phase },
      "failed",
      persist,
      clock(),
    )
  }
  return r
}
