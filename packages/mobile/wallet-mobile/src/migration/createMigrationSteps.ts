/**
 * createMigrationSteps (U3/U4) — the real `MigrationSteps` for the frozen v4
 * generation. `buildExit` drives syncToFreeze → enumerate → buildExitProof and hands
 * the `ExitBundleResult` DTO to an `onProof` observability sink. `withdrawalLanded`/
 * `submitWithdrawal` are the live L1 legs: the landed-check reconciles from candidate-
 * nullifier spentness (survives landing), and the submit hands the escape proof to the
 * stealth EOA. The warm-path proof cache lives INSIDE the v4 runtime (KTD3), not here —
 * the submit needs in-realm v4 material, which the hex `onProof` DTO cannot supply, so a
 * cold boot at `withdrawing` re-proves through the runtime. Reclaim is the SIPA re-deposit
 * (wired in U5). Every leg that touches the v4 runtime runs under the frozen generation's
 * ambient native toolchain (beforeExit/afterExit).
 */
import {
  makeV4GenerationStack,
  registerGenerationStack,
  getGenerationStack,
  type MigrationRecord,
  type MigrationSteps,
} from "@obsidion/front-core"
import type { ExitBundleRequest, ExitBundleResult } from "@obsidion/core/types"
import { makeMobileV4StackDeps, type MobileV4Prover } from "./v4StackDeps"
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
}

export function createMigrationSteps(args: CreateMigrationStepsArgs): MigrationSteps {
  const { frozenVersion, prover, buildRequest, onProof, beforeExit, afterExit, reclaimDeps } = args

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

  return {
    async buildExit(_record: MigrationRecord): Promise<{ amount: string; freezeBlock: number }> {
      return withFrozenToolchain(async () => {
        try {
          const stack = getGenerationStack(frozenVersion)
          // Mirrors MigrationService.exitFrozenGeneration — pure stack orchestration.
          console.log(`[MigrationExit] syncToFreeze (gen ${frozenVersion})…`)
          const freezeBlock = await stack.syncToFreeze()
          console.log(`[MigrationExit] freezeBlock=${freezeBlock}; enumerating frozen notes…`)
          const enumeration = await stack.enumerateFrozenNotes()
          console.log(
            `[MigrationExit] enumerated: ${enumeration.noteCount} notes, total=${enumeration.totalAmount}`,
          )
          if (enumeration.noteCount === 0) return { amount: "0", freezeBlock }
          // Assemble the request (reads device secrets) only once there's something to exit.
          const request = await buildRequest()
          console.log(
            `[MigrationExit] request assembled (recipient ${request.l1Recipient}); building escape proof…`,
          )
          const result = await stack.buildExitProof(request)
          console.log(
            `[MigrationExit] proof built: amount=${result.amount} in ${result.provingMs}ms`,
          )
          onProof?.(result)
          return { amount: enumeration.totalAmount, freezeBlock }
        } catch (err) {
          console.error("[MigrationExit] buildExit failed:", err)
          if (err instanceof Error && err.stack) console.error("[MigrationExit] stack:", err.stack)
          throw err
        }
      })
    },

    // Reconcile-before-submit (R5/KTD3): true once the refund landed on L1. Reads candidate-
    // nullifier spentness (survives landing), NOT the refundable set (empty afterward). On a
    // warm process this is a cheap L1 read; on a cold boot the runtime re-enumerates candidates.
    async withdrawalLanded(_record: MigrationRecord): Promise<boolean> {
      return withFrozenToolchain(() => prover.withdrawalLanded())
    },

    // Non-idempotent L1 submit (gated by withdrawalLanded). Warm cache or re-prove on a cold
    // boot; submits from the stealth EOA (tip 0) and returns the tx hash as exitTxRef.
    async submitWithdrawal(_record: MigrationRecord): Promise<{ exitTxRef: string }> {
      return withFrozenToolchain(async () => {
        const request = await buildRequest()
        console.log(`[MigrationExit] submitting refund to ${request.l1Recipient}…`)
        const exitTxRef = await prover.submitWithdrawal(request.l1Recipient)
        console.log(`[MigrationExit] refund landed: exitTxRef=${exitTxRef}`)
        return { exitTxRef }
      })
    },

    // With the escape refund delivered straight to the SIPA address, reclaim no longer moves
    // value — the seed is the only work. No deps → nothing to seed → treat as done; deps present
    // → false so the single best-effort seed runs once per drive (idempotent upsert on retry).
    async reclaimed(_record: MigrationRecord): Promise<boolean> {
      return !reclaimDeps
    },

    // The refund already delivered the exited ERC20 to the user's v5 SIPA address (the exit's
    // l1Recipient). Seed a best-effort deposit record so the UI shows the pending deposit
    // immediately; v5 discovery/relayer/claim finishes. Resolve fresh here — do NOT call
    // buildRequest() (that boots the v4 exit stack just to read l1Recipient). A failed seed is
    // non-fatal — the funds already moved and discovery would create + claim regardless.
    async reclaim(record: MigrationRecord): Promise<void> {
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
