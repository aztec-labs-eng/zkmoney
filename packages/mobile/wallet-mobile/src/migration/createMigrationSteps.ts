/**
 * createMigrationSteps (U3) — the real `MigrationSteps` for the frozen v4
 * generation. Only `buildExit` is live (proof creation): it registers the v4
 * stack, then drives syncToFreeze → enumerate → buildExitProof and hands the
 * `ExitBundleResult` to an `onProof` sink. The remaining legs are the
 * relayer-delegated L1 submission and reclaim — out of scope for the
 * escape-proof-creation milestone, so they are explicit, marked stubs that keep
 * `advanceMigration` well-formed up to the (expected) `withdrawing` wall.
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

const DEFERRED =
  "deferred: L1 submission/reclaim are relayer-delegated and out of scope for the " +
  "escape-proof-creation milestone"

export interface CreateMigrationStepsArgs {
  /** The frozen generation's on-chain rollup version. */
  frozenVersion: number
  /** The device v4 proving surface (built from sdk-mobile-v4 at the wiring site). */
  prover: MobileV4Prover
  /** Assemble the ExitBundleRequest per run from device state (buildExitBundleRequest). */
  buildRequest: () => ExitBundleRequest | Promise<ExitBundleRequest>
  /** Sink for the built proof — consumed by the (deferred) submit leg. */
  onProof?: (result: ExitBundleResult) => void
  /** Runs when buildExit settles (success OR failure) — restores the ambient native toolchain. */
  afterExit?: () => Promise<void>
}

export function createMigrationSteps(args: CreateMigrationStepsArgs): MigrationSteps {
  const { frozenVersion, prover, buildRequest, onProof, afterExit } = args

  // Register the frozen stack lazily; getGenerationStack wraps it fail-closed.
  registerGenerationStack(frozenVersion, () =>
    makeV4GenerationStack(makeMobileV4StackDeps(prover, { rollupVersion: frozenVersion })),
  )

  return {
    async buildExit(_record: MigrationRecord): Promise<{ amount: string; freezeBlock: number }> {
      try {
        const stack = getGenerationStack(frozenVersion)
        // Mirrors MigrationService.exitFrozenGeneration — pure stack orchestration.
        const freezeBlock = await stack.syncToFreeze()
        const enumeration = await stack.enumerateFrozenNotes()
        if (enumeration.noteCount === 0) return { amount: "0", freezeBlock }
        // Assemble the request (reads device secrets) only once there's something to exit.
        const result = await stack.buildExitProof(await buildRequest())
        onProof?.(result)
        return { amount: enumeration.totalAmount, freezeBlock }
      } finally {
        await afterExit?.()
      }
    },

    async withdrawalLanded(): Promise<boolean> {
      // No L1 submission yet, so nothing has landed. Keeps the reconcile path honest.
      return false
    },
    async submitWithdrawal(): Promise<{ exitTxRef: string }> {
      throw new Error(DEFERRED)
    },
    async reclaimed(): Promise<boolean> {
      return false
    },
    async reclaim(): Promise<void> {
      throw new Error(DEFERRED)
    },
  }
}
