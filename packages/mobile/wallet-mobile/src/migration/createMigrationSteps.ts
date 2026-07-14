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
 * between landing and flip self-heals). Reclaim is the aggregate SIPA deposit-record
 * seed (straight-to-SIPA: the refunds already delivered the value). Every leg that
 * touches the v4 runtime runs under the frozen generation's ambient native toolchain
 * (beforeExit/afterExit).
 */
import {
  makeV4GenerationStack,
  registerGenerationStack,
  getGenerationStack,
  type MigrationRecord,
  type MigrationSteps,
} from "@obsidion/front-core"
import type { ExitBundleRequest, ExitBundleResult } from "@obsidion/core/types"
import { makeMobileV4StackDeps, type MobileV4Prover, type MobileV4UnitOutcome } from "./v4StackDeps"
import { type ReclaimViaSipaDeps } from "./reclaimDeps"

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
   * SIPA reclaim collaborators (U5), built at the wiring site from the resolver, the deposit
   * store, and a stealth-EOA viem client. Canonical-side (v5 band) — no v4 toolchain. Absent →
   * reclaim stays a stub (proof-only builds, e.g. before the shared-infra harness redeploy).
   */
  reclaimDeps?: ReclaimViaSipaDeps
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
    reclaimDeps,
    markMigrated,
    describePaylink,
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
  async function rethrowHumanized(err: unknown): Promise<never> {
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
        console.warn(`[MigrationExit] migrated flip failed for row ${o.key} (re-asserted next pass):`, err)
      }
    }
  }

  return {
    async buildExit(_record: MigrationRecord): Promise<{ amount: string; freezeBlock: number }> {
      return withFrozenToolchain(async () => {
        try {
          const stack = getGenerationStack(frozenVersion)
          // Mirrors MigrationService.exitFrozenGeneration — pure stack orchestration.
          console.log(`[MigrationExit] syncToFreeze (gen ${frozenVersion})…`)
          const freezeBlock = await stack.syncToFreeze()
          console.log(`[MigrationExit] freezeBlock=${freezeBlock}; enumerating exit units…`)
          const enumeration = await stack.enumerateFrozenNotes()
          const outcomes = await prover.unitOutcomes()
          console.log(
            `[MigrationExit] ${outcomes.length} unit(s): ` +
              outcomes.map((o) => `${o.key.slice(0, 10)}=${o.outcome}${o.landed ? "/landed" : ""}`).join(" "),
          )
          // R12: nothing exitable anywhere — complete with amount 0, no proofs, no L1 txs.
          if (outcomes.every((o) => o.outcome === "empty")) {
            console.log("[MigrationExit] nothing to exit (all units empty) — completing with amount 0")
            return { amount: "0", freezeBlock }
          }
          // R13: the record total is the raw in-realm candidate-sum across exited units —
          // stable across landings, so a resume never zeroes an already-set amount.
          const amount = outcomes
            .filter((o) => o.outcome === "exited")
            .reduce((sum, o) => sum + BigInt(o.amount), 0n)
            .toString()
          // Prove only when a refundable (un-landed) note set exists this round.
          if (enumeration.noteCount > 0) {
            // Assemble the request (reads device secrets) only once there's something to prove.
            const request = await buildRequest()
            console.log(
              `[MigrationExit] request assembled (recipient ${request.l1Recipient}); building escape proofs…`,
            )
            const result = await stack.buildExitProof(request)
            console.log(
              `[MigrationExit] proofs built: aggregate=${result.amount} in ${result.provingMs}ms`,
            )
            onProof?.(result)
          } else {
            console.log("[MigrationExit] every exited unit already landed — nothing to prove")
          }
          return { amount, freezeBlock }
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
    async withdrawalLanded(_record: MigrationRecord): Promise<boolean> {
      return withFrozenToolchain(async () => {
        try {
          const outcomes = await prover.unitOutcomes()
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

    // With the escape refunds delivered straight to the SIPA address, reclaim no longer
    // moves value — the seed is the only work. No deps → nothing to seed; amount 0 (a
    // zero-exitable run) → nothing to seed either (never seed a phantom deposit).
    async reclaimed(record: MigrationRecord): Promise<boolean> {
      return !reclaimDeps || (record.amount ?? "0") === "0"
    },

    // The refunds already delivered the exited ERC20 (account + escrows) to the user's v5
    // SIPA address (the exits' bound l1Recipient). Seed a best-effort deposit record with
    // the aggregate so the UI shows the pending deposit immediately; v5 discovery/relayer/
    // claim finishes. Resolve fresh here — do NOT call buildRequest() (that boots the v4
    // exit stack just to read l1Recipient). A failed seed is non-fatal — the funds already
    // moved and discovery would create + claim regardless.
    async reclaim(record: MigrationRecord): Promise<void> {
      // Last flip pass: withdrawing is the only phase that flips rows, so re-assert here
      // (best-effort, canonical-side — no v4 toolchain) to catch a row whose landing raced
      // the final withdrawing pass. Monotonic + self-filtering, so a redundant call is a no-op.
      if (markMigrated) {
        try {
          await withFrozenToolchain(async () => flipLandedRows(await prover.unitOutcomes()))
        } catch (err) {
          console.warn("[MigrationReclaim] final row-flip pass failed (non-fatal):", err)
        }
      }
      if (!reclaimDeps) return
      try {
        const sipaAddress = await reclaimDeps.resolveOwnSipaAddress()
        await reclaimDeps.seedDepositRecord(sipaAddress, record.amount ?? "0")
      } catch (err) {
        console.warn("[MigrationReclaim] deposit-record seed failed (non-fatal):", err)
      }
    },
  }
}
