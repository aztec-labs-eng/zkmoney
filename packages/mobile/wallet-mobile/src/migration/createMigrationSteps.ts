/**
 * createMigrationSteps — the real `MigrationSteps` for the frozen v4
 * generation. `buildExit` drives syncToFreeze → enumerate (account + escrow exit
 * units) → buildExitProof and hands the `ExitBundleResult` DTO to an `onProof`
 * observability sink. `withdrawalLanded`/`submitWithdrawal` are the live legs: the
 * landed-check reconciles per-unit from candidate-nullifier spentness (survives
 * landing), and the submit fills up to MAX_EXIT_CALLS_PER_TX distinct-unit payloads and
 * broadcasts them as one transaction on the canonical rollup for a relayer to execute
 * (recipient = the run's SIPA address, bound in the proofs). The warm
 * proof cache lives INSIDE the v4 runtime, not here — a cold boot at
 * `withdrawing` re-proves through the runtime. Escrow rows whose refund landed flip
 * to migrated via `markMigrated` (monotonic, re-asserted on every pass — a kill
 * between landing and flip self-heals). Straight-to-SIPA delivers the refunds to the
 * user's v5 SIPA address, where the normal deposit discovery→sweep→claim pipeline
 * lands them — reclaim moves no value and seeds no record; it only re-asserts the
 * migrated row flip. Every leg that touches the v4 runtime holds the frozen generation's
 * toolchain lease for its duration; the broadcast runs after that lease releases, on the
 * canonical fork.
 */
import {
  makeV4GenerationStack,
  registerGenerationStack,
  getGenerationStack,
  MAX_DEPOSIT_ATTEMPTS,
  MigrationStepError,
  unitsAwaitingExecution,
  type MigrationLandedResult,
  type MigrationRecord,
  type MigrationResidual,
  type ExitOperations,
  type MigrationSteps,
  type SubmitWithdrawalResult,
} from "@obsidion/front-core"
import type { ExitBundleRequest, ExitBundleResult } from "@obsidion/core/types"
import { MAX_EXIT_CALLS_PER_TX } from "@obsidion/core/constants"
import {
  makeMobileV4StackDeps,
  type MobileV4ExitPayload,
  type MobileV4Prover,
  type MobileV4UnitOutcome,
} from "./v4StackDeps"
import type { BroadcastedOperation } from "./broadcastExitOperation"
import { withFrozenToolchainLease } from "../platform/generationToolchain"
import { logger } from "@/utils/logger"

export interface CreateMigrationStepsArgs {
  /** The frozen generation's on-chain rollup version. */
  frozenVersion: number
  /** The device v4 proving surface (built from sdk-mobile-v4 at the wiring site). */
  prover: MobileV4Prover
  /** Assemble the ExitBundleRequest per run from device state (buildExitBundleRequest). */
  buildRequest: () => ExitBundleRequest | Promise<ExitBundleRequest>
  /** Observability sink for the built proof DTO (progress UI/logging). Not the submit cache. */
  onProof?: (result: ExitBundleResult) => void
  /**
   * Publish up to MAX_EXIT_CALLS_PER_TX payloads as ONE v5 L2 transaction. Injected so this
   * module stays free of the canonical wallet/PXE surface, which the wiring site owns.
   */
  broadcastOperations: (payloads: MobileV4ExitPayload[]) => Promise<BroadcastedOperation[]>
  /** The canonical L2 account this run is pinned to. */
  canonicalAccount: () => Promise<string>
  /**
   * The canonical node's finalized L2 block. Once a broadcast's own block is finalized the node
   * stops serving its payload, so no new relayer can pick it up. Deliberately no wall-clock
   * fallback: firing early would publish an extra live operation for no benefit.
   */
  finalizedL2Block: () => Promise<number>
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
// outcome enum are consumed. A reason is only valid on an empty deposit unit, or as
// "transient" on an empty escrow unit (a build-failure mask). Anything unrecognized
// terminalizes — the fail-safe direction is retry, never drop, never done.
const UNIT_KINDS = new Set(["account", "escrow", "deposit"])
const UNIT_OUTCOMES = new Set(["exited", "empty"])
const UNIT_REASONS = new Set(["already-claimed", "transient"])

function validateOutcomes(outcomes: MobileV4UnitOutcome[]): MobileV4UnitOutcome[] {
  for (const o of outcomes) {
    // A masked deposit (empty) MUST name its reason — a reasonless deposit+empty is the exact
    // silent-drop shape fail-closed refuses. An empty escrow MAY read "transient" (its unit
    // build failed); every other unit must carry no reason at all.
    const isDepositEmpty = o.kind === "deposit" && o.outcome === "empty"
    const isEscrowEmpty = o.kind === "escrow" && o.outcome === "empty"
    const reasonOk = isDepositEmpty
      ? o.reason !== undefined && UNIT_REASONS.has(o.reason)
      : isEscrowEmpty
        ? o.reason === undefined || o.reason === "transient"
        : o.reason === undefined
    if (!UNIT_KINDS.has(o.kind) || !UNIT_OUTCOMES.has(o.outcome) || !reasonOk) {
      throw new Error(
        `v4 exit: unrecognized unit outcome (key=${o.key} kind=${o.kind} outcome=${o.outcome} reason=${o.reason}) — refusing to proceed`,
      )
    }
  }
  return outcomes
}

/**
 * Bounded-attempts bookkeeping for transient units (deposits and build-failed escrows) — the
 * single counter site. A transient below the bound counts an attempt and lands in `retryKeys`
 * (the caller terminalizes with the patched counts); at the bound it converts to a named
 * residual and the run proceeds without it. An escrow residual names the row txHash in the
 * `sipaAddress` slot (unit keys are txHash for escrows, `sipa:leaf` for deposits). Counts are
 * never reset, so the conversion is idempotent across re-runs.
 */
function tallyTransients(
  outcomes: MobileV4UnitOutcome[],
  record: MigrationRecord,
): { attempts: Record<string, number>; residuals: MigrationResidual[]; retryKeys: string[] } {
  const attempts = { ...(record.depositAttempts ?? {}) }
  const residuals: MigrationResidual[] = []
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
  return { attempts, residuals, retryKeys }
}

/** Union by (address, reason) so re-running a pass never duplicates an already-named residual. */
function mergeResiduals(
  existing: MigrationResidual[] | undefined,
  added: MigrationResidual[],
): MigrationResidual[] {
  const out = [...(existing ?? [])]
  for (const r of added) {
    if (!out.some((e) => e.sipaAddress === r.sipaAddress && e.reason === r.reason)) out.push(r)
  }
  return out
}

// The patch is the only channel a failing step has onto the record, so it must carry the residuals
// too — a max-attempts write-off discovered in the same pass as a sibling retry is otherwise lost.
const transientError = (
  retryKeys: string[],
  attempts: Record<string, number>,
  residuals: MigrationResidual[],
) =>
  new MigrationStepError(
    `v4 exit: unit(s) ${retryKeys.join(", ")} failed transiently — tap retry`,
    { depositAttempts: attempts, residuals },
  )

/** Operations whose payloads the node no longer serves, in persisted traversal order. */
function staleEntries(
  record: MigrationRecord,
): Array<{ unitKey: string; batch: number; nullifiers: string[] }> {
  const stale = []
  for (const [unitKey, batches] of Object.entries(record.operations ?? {})) {
    for (const [batch, entry] of Object.entries(batches)) {
      if (entry.state === "stale") {
        stale.push({ unitKey, batch: Number(batch), nullifiers: entry.nullifiers })
      }
    }
  }
  return stale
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
    broadcastOperations,
    canonicalAccount,
    finalizedL2Block,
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

  // Every v4-runtime leg needs the frozen generation's ambient native selectors. The lease is
  // what makes that exclusive: binding is process-ambient module state, so without it a canonical
  // background pass already in flight keeps running while this flips the fork underneath it — and
  // a wrong-fork proof is silent, not an error. `beforeExit`/`afterExit` bind through the unlocked
  // path because they run inside the lease this already holds.
  async function withFrozenToolchain<T>(fn: () => Promise<T>): Promise<T> {
    return withFrozenToolchainLease(frozenVersion, async () => {
      try {
        await beforeExit?.()
        return await fn()
      } finally {
        await afterExit?.()
      }
    })
  }

  // Escrow errors reach the record's user-visible `error` — humanize them once here.
  // A MigrationStepError passes through intact: its recordPatch must reach advanceMigration.
  async function humanizedError(err: unknown): Promise<Error> {
    if (err instanceof MigrationStepError) return err
    const message = err instanceof Error ? err.message : String(err)
    return new Error(await humanizeEscrowError(message, describePaylink))
  }

  async function rethrowHumanized(err: unknown): Promise<never> {
    throw await humanizedError(err)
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
        logger.warn(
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
          logger.log(`[MigrationExit] syncToFreeze (gen ${frozenVersion})…`)
          const freezeBlock = await stack.syncToFreeze()
          logger.log(`[MigrationExit] freezeBlock=${freezeBlock}; enumerating exit units…`)
          const enumeration = await stack.enumerateFrozenNotes()
          // Prove BEFORE reading outcomes: a deposit's benign/transient class is only set
          // during the build attempt, and the amount / attempt bookkeeping below must see it.
          // A round where every provable unit masks throws the "nothing to exit" sentinel —
          // swallow it (the classification now lives on the units); any other error is real.
          if (enumeration.noteCount > 0) {
            const request = await buildRequest()
            logger.log(
              `[MigrationExit] request assembled (recipient ${request.l1Recipient}); building escape proofs…`,
            )
            try {
              const result = await stack.buildExitProof(request)
              logger.log(
                `[MigrationExit] proofs built: aggregate=${result.amount} in ${result.provingMs}ms`,
              )
              onProof?.(result)
            } catch (err) {
              const message = err instanceof Error ? err.message : String(err)
              if (!/nothing to exit this round/.test(message)) throw err
              logger.log("[MigrationExit] every provable unit masked (benign/transient/landed)")
            }
          }
          const outcomes = validateOutcomes(await prover.unitOutcomes())
          logger.log(
            `[MigrationExit] ${outcomes.length} unit(s): ` +
              outcomes
                .map((o) => `${o.key.slice(0, 10)}=${o.outcome}${o.landed ? "/landed" : ""}`)
                .join(" "),
          )
          // Enumeration residuals (e.g. missing-message-secret) ride the record, not just logs.
          const residuals: MigrationResidual[] = getDepositCandidates
            ? [...(await getDepositCandidates()).residuals]
            : []
          const tally = tallyTransients(outcomes, record)
          const attempts = tally.attempts
          residuals.push(...tally.residuals)
          if (tally.retryKeys.length > 0) throw transientError(tally.retryKeys, attempts, residuals)
          // Always carry residuals/attempts (even empty) so a prior run's stale entries clear.
          const extras = { residuals, depositAttempts: attempts }
          // R12: nothing exitable anywhere — complete with amount 0, no proofs, no L1 txs.
          // Benign (already-claimed) and escaped deposits are empty and complete the same way;
          // their value is never claimed by the amount.
          if (outcomes.every((o) => o.outcome === "empty")) {
            logger.log(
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
          logger.error("[MigrationExit] buildExit failed:", err)
          if (err instanceof Error && err.stack) logger.error("[MigrationExit] stack:", err.stack)
          return rethrowHumanized(err)
        }
      })
    },

    // Aggregate post-submit reconcile: true once EVERY nonempty unit's refund landed
    // on L1 (per-unit candidate-nullifier spentness — survives landing). All-empty units
    // (nothing to exit) also read true so a zero-exitable resume walks straight through.
    // Flip landed rows on EVERY withdrawing pass, unconditionally — flipLandedRows self-
    // filters to exited-and-landed units off a live per-unit read, so a partial-landing
    // resume (some units landed, a sibling still failing → aggregate false) still flips the
    // landed rows. This is the only flip pass the machine runs before it leaves withdrawing.
    async withdrawalLanded(record: MigrationRecord): Promise<MigrationLandedResult> {
      return withFrozenToolchain(async () => {
        try {
          const outcomes = validateOutcomes(await prover.unitOutcomes())
          // An un-escaped transient must never read as empty here either (fail-safe = retry).
          // It counts its attempt through the same tally as buildExit, so the bound stays
          // reachable for a transient first seen after the record left `exiting`. Merged rather
          // than replaced: `buildExit`'s enumeration residuals are already on the record and this
          // pass has no way to re-derive them.
          const { attempts, residuals, retryKeys } = tallyTransients(outcomes, record)
          const merged = mergeResiduals(record.residuals, residuals)
          if (retryKeys.length > 0) throw transientError(retryKeys, attempts, merged)
          const extras = { residuals: merged, depositAttempts: attempts }
          if (outcomes.every((o) => o.outcome === "empty")) return { landed: true, ...extras }
          await flipLandedRows(outcomes)
          return { landed: await prover.withdrawalLanded(), ...extras }
        } catch (err) {
          return rethrowHumanized(err)
        }
      })
    },

    /**
     * Fill up to MAX_EXIT_CALLS_PER_TX payloads and broadcast them as ONE v5 transaction.
     * `withdrawing` spans BOTH toolchain windows: every payload is built with the v4 fork bound
     * under one lease, the lease is released, and the broadcast is an ordinary v5 transaction. A
     * reader who sees this step only half-wrapped in `withFrozenToolchain` is looking at the
     * design, not a bug — re-wrapping the whole thing would prove the v5 broadcast on the v4 fork.
     */
    async submitWithdrawal(record: MigrationRecord): Promise<SubmitWithdrawalResult> {
      // A stale entry is rebuilt from its PERSISTED nullifier set, never re-selected. Fresh
      // selection takes the next unspent slice, and after a restart candidate ordering can differ
      // — so it could hand back a different slice under the original batch's key, leaving the
      // record tracking one operation while two are live. Unspent stales are drained first; a
      // late-executed stale falls through to fresh work. Each selected unit joins the skip set:
      // a unit's round index derives from on-chain spent count, which only advances after
      // landing, so re-selecting it in the same batch would hand back the same slice.
      const stale = staleEntries(record)
      const payloads: MobileV4ExitPayload[] = []
      let failure: { error: unknown } | undefined
      try {
        await withFrozenToolchain(async () => {
          const skipUnitKeys = new Set(unitsAwaitingExecution(record))
          try {
            for (const entry of stale) {
              if (payloads.length >= MAX_EXIT_CALLS_PER_TX) return
              // One batch never carries two slices of a unit (round index only advances on
              // landing), so a unit already selected — or still awaiting execution — is skipped.
              if (skipUnitKeys.has(entry.unitKey)) continue
              // A deferred relayer can execute after the entry was marked stale. Recheck the
              // exact persisted batch before rebuilding. If it landed, fresh selection still
              // gets its real retry attempt before aggregate reconciliation.
              if (await prover.nullifiersSpent(entry.nullifiers)) continue
              const rebuilt = await prover.nextExitPayload({ rebuild: entry })
              if (rebuilt) {
                payloads.push(rebuilt)
                skipUnitKeys.add(rebuilt.unitKey)
              }
            }
            while (payloads.length < MAX_EXIT_CALLS_PER_TX) {
              const payload = await prover.nextExitPayload({ skipUnitKeys: [...skipUnitKeys] })
              if (!payload) return
              if (skipUnitKeys.has(payload.unitKey)) {
                // A prover that ignores the skip gate would hand back a slice already in the
                // batch. Stop filling with what is built — progress still lands — but say so:
                // a silent truncation would hide the prover regression indefinitely.
                console.warn(
                  `[MigrationExit] prover re-offered gated unit ${payload.unitKey} — truncating batch`,
                )
                return
              }
              payloads.push(payload)
              skipUnitKeys.add(payload.unitKey)
            }
          } catch (err) {
            // Partial-batch policy: stop filling on the first proof failure and keep what
            // proved — failures are usually common-cause, so continuing buys little. The
            // failure surfaces only AFTER the proven siblings' entries are durable (the driver
            // persists them before rethrowing). With nothing built there is nothing to protect.
            if (payloads.length === 0) throw err
            failure = { error: await humanizedError(err) }
          }
        })
      } catch (err) {
        return rethrowHumanized(err)
      }
      if (payloads.length === 0) return { kind: "none-remaining" }

      let broadcasts
      try {
        const slices = payloads.map((p) => `${p.unitKey}#${p.batch}`).join(", ")
        logger.log(`[MigrationExit] broadcasting ${payloads.length} operation(s): ${slices}…`)
        broadcasts = await broadcastOperations(payloads)
        logger.log(`[MigrationExit] broadcast operationIds=${broadcasts.map((b) => b.operationId).join(", ")}`)
      } catch (err) {
        return rethrowHumanized(err)
      }

      // Flip AFTER a successful broadcast, in its own guard: a post-broadcast L1-read hiccup
      // must not fail a record whose operations are already live. A missed flip re-asserts on
      // the next withdrawing pass and in reclaim.
      try {
        await withFrozenToolchain(async () => flipLandedRows(await prover.unitOutcomes()))
      } catch (err) {
        logger.warn("[MigrationExit] post-broadcast row flip failed (re-asserted later):", err)
      }

      return {
        kind: "broadcast-many",
        entries: broadcasts.map((b) => ({
          unitKey: b.unitKey,
          batch: b.batch,
          entry: {
            operationId: b.operationId,
            broadcastAtL2Block: b.broadcastAtL2Block,
            nullifiers: b.nullifiers,
            state: "broadcast" as const,
          },
        })),
        ...(failure ? { failure } : {}),
      }
    },

    async canonicalAccount(): Promise<string> {
      return canonicalAccount()
    },

    /**
     * Re-read every non-executed operation. `executed` once this batch's own nullifiers read spent —
     * the unit-level landed check cannot answer that, since it is true only when EVERY candidate
     * is spent. `stale` once the broadcast transaction finalized with them still unspent: the node
     * no longer serves the payload, so no NEW relayer can discover it. `stale` does not assert the
     * original is dead — a deferred relayer may still execute it — it only stops the record waiting
     * on something undiscoverable. The submit seam rechecks its persisted nullifiers before rebuild.
     */
    async reconcileOperations(record: MigrationRecord): Promise<ExitOperations> {
      const operations = record.operations ?? {}
      const finalized = await finalizedL2Block()
      const next: ExitOperations = {}
      for (const [unitKey, batches] of Object.entries(operations)) {
        next[unitKey] = {}
        for (const [batch, entry] of Object.entries(batches)) {
          next[unitKey][Number(batch)] =
            entry.state === "executed"
              ? entry
              : await withFrozenToolchain(async () => {
                  const spent = await prover.nullifiersSpent(entry.nullifiers)
                  if (spent) return { ...entry, state: "executed" as const }
                  if (entry.state === "stale") return entry
                  if (finalized >= entry.broadcastAtL2Block) {
                    logger.log(
                      `[MigrationExit] ${unitKey} batch ${batch} went stale (payload no longer served) — rebuildable`,
                    )
                    return { ...entry, state: "stale" as const }
                  }
                  return entry
                })
        }
      }
      return next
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
        logger.warn("[MigrationReclaim] final row-flip pass failed (non-fatal):", err)
      }
    },
  }
}
