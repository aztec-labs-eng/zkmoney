/**
 * createMigrationSteps (U3/U4) — the real `MigrationSteps` for the frozen v4
 * generation. `buildExit` drives syncToFreeze → enumerate (account + escrow exit
 * units) → buildExitProof and hands the `ExitBundleResult` DTO to an `onProof`
 * observability sink. `withdrawalLanded`/`submitWithdrawal` are the live L1 legs:
 * the landed-check reconciles per-unit from candidate-nullifier spentness (survives
 * landing), and the submit hands each un-landed unit's escape proof to the stealth
 * EOA signer (recipient = the run's SIPA address, bound in the proofs). The warm
 * proof cache lives INSIDE the v4 runtime (KTD3), not here — a cold boot at
 * `withdrawing` re-proves through the runtime. Escrow rows whose refund landed flip
 * to migrated via `markMigrated` (monotonic, re-asserted on every pass — a kill
 * between landing and flip self-heals). Straight-to-SIPA delivers the refunds to the
 * user's v5 SIPA address, where the normal deposit discovery→sweep→claim pipeline
 * lands them — reclaim moves no value and seeds no record; it only re-asserts the
 * migrated row flip. Every leg that touches the v4 runtime runs under the frozen
 * generation's ambient native toolchain (beforeExit/afterExit).
 */
import {
  makeV4GenerationStack,
  registerGenerationStack,
  getGenerationStack,
  MAX_DEPOSIT_ATTEMPTS,
  MigrationStepError,
  type MigrationRecord,
  type MigrationResidual,
  type MigrationSteps,
} from "@obsidion/front-core"
import type { ExitBundleRequest, ExitBundleResult } from "@obsidion/core/types"
import { makeMobileV4StackDeps, type MobileV4Prover, type MobileV4UnitOutcome } from "./v4StackDeps"

export interface CreateMigrationStepsArgs {
  /** The frozen generation's on-chain rollup version. */
  frozenVersion: number
  /** The device v4 proving surface (built from sdk-mobile-v4 at the wiring site). */
  prover: MobileV4Prover
  /** Assemble the ExitBundleRequest per run from device state (buildExitBundleRequest). */
  buildRequest: () => ExitBundleRequest | Promise<ExitBundleRequest>
  /** Observability sink for the built proof DTO (progress UI/logging). Not the submit cache. */
  onProof?: (result: ExitBundleResult) => void
  /** Runs before a v4-runtime leg starts — re-asserts the frozen generation's ambient native toolchain. */
  beforeExit?: () => Promise<void>
  /** Runs when a v4-runtime leg settles (success OR failure) — restores the ambient native toolchain. */
  afterExit?: () => Promise<void>
  /**
   * Monotonic migrated flip for an exited-and-landed escrow row (front-core
   * markPaylinkMigrated), keyed by the row's create txHash. Best-effort per row;
   * re-asserted on every landed pass.
   */
  markMigrated?: (rowTxHash: string) => Promise<unknown>
  /**
   * Human label for the paylink behind a row txHash prefix (counterparty/amount) —
   * feeds the user-facing failure copy. The raw tx hash stays in the logged error.
   */
  describePaylink?: (txHashPrefix: string) => Promise<string | null>
  /**
   * Deposit-exit enumeration (front-core enumerateDepositExitCandidates bound at the
   * wiring site; the same source feeds the prover's candidates). Its residuals land on
   * the record — visible done-with-residual, never log-only.
   */
  getDepositCandidates?: () => Promise<{ residuals: MigrationResidual[] }>
}

// FAIL-CLOSED (the frozen realm is integrity-untrusted): only exact matches to the closed
// outcome enum are consumed. A reason is only valid on an empty deposit unit. Anything
// unrecognized terminalizes — the fail-safe direction is retry, never drop, never done.
const UNIT_KINDS = new Set(["account", "escrow", "deposit"])
const UNIT_OUTCOMES = new Set(["exited", "empty"])
const UNIT_REASONS = new Set(["already-claimed", "transient"])

function validateOutcomes(outcomes: MobileV4UnitOutcome[]): MobileV4UnitOutcome[] {
  for (const o of outcomes) {
    // A masked deposit (empty) MUST name its reason — a reasonless deposit+empty is the exact
    // silent-drop shape fail-closed refuses. Every other unit must carry no reason at all.
    const isDepositEmpty = o.kind === "deposit" && o.outcome === "empty"
    const reasonOk = isDepositEmpty
      ? o.reason !== undefined && UNIT_REASONS.has(o.reason)
      : o.reason === undefined
    if (!UNIT_KINDS.has(o.kind) || !UNIT_OUTCOMES.has(o.outcome) || !reasonOk) {
      throw new Error(
        `v4 exit: unrecognized unit outcome (key=${o.key} kind=${o.kind} outcome=${o.outcome} reason=${o.reason}) — refusing to proceed`,
      )
    }
  }
  return outcomes
}

/** Escaped = a transient deposit whose attempt count reached the bound (rides as a residual). */
function isEscaped(o: MobileV4UnitOutcome, attempts: Record<string, number> | undefined): boolean {
  return o.reason === "transient" && (attempts?.[o.key] ?? 0) >= MAX_DEPOSIT_ATTEMPTS
}

// The runtime names a failing escrow unit by its row-txHash short-form (never the link).
const ESCROW_FAILURE_RE = /paylink (0x[0-9a-fA-F]{4,})…/

/**
 * Rewrite a runtime escrow failure into user-facing copy naming the paylink by its human
 * fields, keeping the tx-hash prefix for support. Non-escrow errors pass through verbatim.
 */
export async function humanizeEscrowError(
  message: string,
  describePaylink?: (txHashPrefix: string) => Promise<string | null>,
): Promise<string> {
  const match = ESCROW_FAILURE_RE.exec(message)
  if (!match || !describePaylink) return message
  let label: string | null = null
  try {
    label = await describePaylink(match[1])
  } catch {
    return message
  }
  if (!label) return message
  return `Couldn't migrate the paylink ${label}. Tap retry to try again. (${match[1]}…)`
}

export function createMigrationSteps(args: CreateMigrationStepsArgs): MigrationSteps {
  const {
    frozenVersion,
    prover,
    buildRequest,
    onProof,
    beforeExit,
    afterExit,
    markMigrated,
    describePaylink,
    getDepositCandidates,
  } = args

  // Register the frozen stack lazily; getGenerationStack wraps it fail-closed.
  registerGenerationStack(frozenVersion, () =>
    makeV4GenerationStack(makeMobileV4StackDeps(prover, { rollupVersion: frozenVersion })),
  )

  // Every v4-runtime leg (enumerate/prove/submit) needs the frozen generation's ambient
  // native selectors; restore the canonical stack when it settles so v5 background ops recover.
  async function withFrozenToolchain<T>(fn: () => Promise<T>): Promise<T> {
    try {
      await beforeExit?.()
      return await fn()
    } finally {
      await afterExit?.()
    }
  }

  // Escrow errors reach the record's user-visible `error` — humanize them once here.
  // A MigrationStepError passes through intact: its recordPatch must reach advanceMigration.
  async function rethrowHumanized(err: unknown): Promise<never> {
    if (err instanceof MigrationStepError) throw err
    const message = err instanceof Error ? err.message : String(err)
    throw new Error(await humanizeEscrowError(message, describePaylink))
  }

  // R15: flip exited-and-landed escrow rows to migrated. Monotonic and best-effort per
  // row — a failed write re-asserts on the next landed pass. The exited-and-landed
  // predicate mirrors the tested v4ProverRuntime.rowsToFlip (kept in step by convention).
  async function flipLandedRows(outcomes: MobileV4UnitOutcome[]): Promise<void> {
    if (!markMigrated) return
    for (const o of outcomes) {
      if (o.kind !== "escrow" || o.outcome !== "exited" || !o.landed) continue
      try {
        await markMigrated(o.key)
      } catch (err) {
        console.warn(
          `[MigrationExit] migrated flip failed for row ${o.key} (re-asserted next pass):`,
          err,
        )
      }
    }
  }

  return {
    async buildExit(record: MigrationRecord): Promise<{
      amount: string
      freezeBlock: number
      residuals?: MigrationResidual[]
      depositAttempts?: Record<string, number>
    }> {
      return withFrozenToolchain(async () => {
        try {
          const stack = getGenerationStack(frozenVersion)
          // Mirrors MigrationService.exitFrozenGeneration — pure stack orchestration.
          console.log(`[MigrationExit] syncToFreeze (gen ${frozenVersion})…`)
          const freezeBlock = await stack.syncToFreeze()
          console.log(`[MigrationExit] freezeBlock=${freezeBlock}; enumerating exit units…`)
          const enumeration = await stack.enumerateFrozenNotes()
          // Prove BEFORE reading outcomes: a deposit's benign/transient class is only set
          // during the build attempt, and the amount / attempt bookkeeping below must see it.
          // A round where every provable unit masks throws the "nothing to exit" sentinel —
          // swallow it (the classification now lives on the units); any other error is real.
          if (enumeration.noteCount > 0) {
            const request = await buildRequest()
            console.log(
              `[MigrationExit] request assembled (recipient ${request.l1Recipient}); building escape proofs…`,
            )
            try {
              const result = await stack.buildExitProof(request)
              console.log(
                `[MigrationExit] proofs built: aggregate=${result.amount} in ${result.provingMs}ms`,
              )
              onProof?.(result)
            } catch (err) {
              const message = err instanceof Error ? err.message : String(err)
              if (!/nothing to exit this round/.test(message)) throw err
              console.log("[MigrationExit] every provable unit masked (benign/transient/landed)")
            }
          }
          const outcomes = validateOutcomes(await prover.unitOutcomes())
          console.log(
            `[MigrationExit] ${outcomes.length} unit(s): ` +
              outcomes
                .map((o) => `${o.key.slice(0, 10)}=${o.outcome}${o.landed ? "/landed" : ""}`)
                .join(" "),
          )
          // Enumeration residuals (e.g. missing-message-secret) ride the record, not just logs.
          const residuals: MigrationResidual[] = getDepositCandidates
            ? [...(await getDepositCandidates()).residuals]
            : []
          // Bounded attempts: a transient deposit counts an attempt and terminalizes (retry);
          // at the bound it converts to a named residual and the run proceeds without it.
          // Counts are never reset, so the conversion is idempotent across re-runs.
          const attempts = { ...(record.depositAttempts ?? {}) }
          const retryKeys: string[] = []
          for (const o of outcomes) {
            if (o.reason !== "transient") continue
            const n = attempts[o.key] ?? 0
            if (n >= MAX_DEPOSIT_ATTEMPTS) {
              residuals.push({ sipaAddress: o.key.split(":")[0], reason: "max-attempts" })
            } else {
              attempts[o.key] = n + 1
              retryKeys.push(o.key)
            }
          }
          if (retryKeys.length > 0) {
            throw new MigrationStepError(
              `v4 exit: deposit unit(s) ${retryKeys.join(", ")} failed transiently — tap retry`,
              { depositAttempts: attempts },
            )
          }
          // Always carry residuals/attempts (even empty) so a prior run's stale entries clear.
          const extras = { residuals, depositAttempts: attempts }
          // R12: nothing exitable anywhere — complete with amount 0, no proofs, no L1 txs.
          // Benign (already-claimed) and escaped deposits are empty and complete the same way;
          // their value is never claimed by the amount.
          if (outcomes.every((o) => o.outcome === "empty")) {
            console.log(
              "[MigrationExit] nothing to exit (all units empty) — completing with amount 0",
            )
            return { amount: "0", freezeBlock, ...extras }
          }
          // R13: the record total is the raw in-realm candidate-sum across exited units —
          // stable across landings, so a resume never zeroes an already-set amount. Read from
          // the post-proof outcomes, so a deposit masked benign/transient is never counted.
          const amount = outcomes
            .filter((o) => o.outcome === "exited")
            .reduce((sum, o) => sum + BigInt(o.amount), 0n)
            .toString()
          return { amount, freezeBlock, ...extras }
        } catch (err) {
          console.error("[MigrationExit] buildExit failed:", err)
          if (err instanceof Error && err.stack) console.error("[MigrationExit] stack:", err.stack)
          return rethrowHumanized(err)
        }
      })
    },

    // Reconcile-before-submit (R9/R11/KTD3): true once EVERY nonempty unit's refund landed
    // on L1 (per-unit candidate-nullifier spentness — survives landing). All-empty units
    // (nothing to exit) also read true so a zero-exitable resume walks straight through.
    // Flip landed rows on EVERY withdrawing pass, unconditionally — flipLandedRows self-
    // filters to exited-and-landed units off a live per-unit read, so a partial-landing
    // resume (some units landed, a sibling still failing → aggregate false) still flips the
    // landed rows. This is the only flip pass the machine runs before it leaves withdrawing.
    async withdrawalLanded(record: MigrationRecord): Promise<boolean> {
      return withFrozenToolchain(async () => {
        try {
          const outcomes = validateOutcomes(await prover.unitOutcomes())
          // An un-escaped transient must never read as empty here either (fail-safe = retry).
          const stuck = outcomes.filter(
            (o) => o.reason === "transient" && !isEscaped(o, record.depositAttempts),
          )
          if (stuck.length > 0) {
            throw new Error(
              `v4 exit: deposit unit(s) ${stuck
                .map((o) => o.key)
                .join(", ")} failed transiently — tap retry`,
            )
          }
          if (outcomes.every((o) => o.outcome === "empty")) return true
          await flipLandedRows(outcomes)
          return prover.withdrawalLanded()
        } catch (err) {
          return rethrowHumanized(err)
        }
      })
    },

    // Per-unit L1 submits (gated by withdrawalLanded; the runtime skips landed units
    // before any re-prove). Submits from the stealth EOA signer to the bound SIPA
    // recipient (tip 0); returns the last tx hash as exitTxRef.
    async submitWithdrawal(_record: MigrationRecord): Promise<{ exitTxRef: string }> {
      return withFrozenToolchain(async () => {
        let exitTxRef: string
        try {
          const request = await buildRequest()
          console.log(`[MigrationExit] submitting refunds to ${request.l1Recipient}…`)
          exitTxRef = await prover.submitWithdrawal(request.l1Recipient)
          console.log(`[MigrationExit] refunds landed: exitTxRef=${exitTxRef}`)
        } catch (err) {
          return rethrowHumanized(err)
        }
        // Flip AFTER a successful submit, in its own guard: a post-submit L1-read hiccup
        // must not fail a record whose refunds already landed or drop the exitTxRef. A
        // missed flip re-asserts on the next withdrawing pass and in reclaim.
        try {
          await flipLandedRows(await prover.unitOutcomes())
        } catch (err) {
          console.warn("[MigrationExit] post-submit row flip failed (re-asserted later):", err)
        }
        return { exitTxRef }
      })
    },

    // Straight-to-SIPA: the refunds already delivered the exited ERC20 (account + escrows)
    // to the user's v5 SIPA address (the exits' bound l1Recipient), and the normal deposit
    // discovery→sweep→claim pipeline lands it as a regular SIPA deposit — nothing to reclaim.
    async reclaimed(_record: MigrationRecord): Promise<boolean> {
      return !markMigrated
    },

    // Last flip pass: withdrawing is the only other phase that flips rows, so re-assert here
    // to catch a row whose landing raced the final withdrawing pass. Monotonic +
    // self-filtering, so a redundant call is a no-op.
    async reclaim(_record: MigrationRecord): Promise<void> {
      try {
        await withFrozenToolchain(async () => flipLandedRows(await prover.unitOutcomes()))
      } catch (err) {
        console.warn("[MigrationReclaim] final row-flip pass failed (non-fatal):", err)
      }
    },
  }
}
