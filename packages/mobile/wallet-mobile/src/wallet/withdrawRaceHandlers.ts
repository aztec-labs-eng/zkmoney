/**
 * Race-terminal handlers for withdraw rows.
 *
 * Pure module-level functions (NOT a hook). Drive the four-branch race-
 * terminal logic for L2 withdraw rows so the cross-store cancel router and
 * the in-flight `useWithdrawFlow` agree on who owns the writeback.
 *
 * Why a module, not a hook:
 *   - Subscription registration is boot-only (`app/_layout.tsx`), not at
 *     `useWithdrawIntegration` mount. Component-mount registration would
 *     miss the activity-tab cold-launch case where the WithdrawFlow page
 *     isn't mounted, AND would double-fire branches if both boot and the
 *     component register subscribers concurrently.
 *   - Handlers must not close over wallet/tracker/storage instances —
 *     `obsidionWallet` can change identity mid-session (account swap, dev
 *     reload). Boot resolves dependencies via getters at handler-fire time.
 *
 * Branches:
 *   - mined-as-replacement → cancelByLocalId(localId, "via-on-chain-race").
 *     Skip tracker.watch; the L1 redeem is no-op'd because the L2 burn was
 *     fenced by the cancel's nullifier collision.
 *   - mined-as-original    → tracker.watch(record). The L2 burn landed; the
 *     race lost, so the L1 finalization is watched normally.
 *   - already-mined-skip    → tracker.watch. Race never started because the
 *     original was already mined when probed; same handling as
 *     mined-as-original.
 *   - both-failed           → patch phase=failed with descriptive error.
 *   - submit-error          → no-op. The replacement tx never made it to the
 *     mempool; the original may still mine and the existing polling loop
 *     keeps tracking it.
 */

import type {
  TxRaceRecord,
  WithdrawalRecord,
  WithdrawalStorage,
  WithdrawalTrackingService,
} from "@obsidion/front-core"
import { logger } from "@/utils/logger"

export interface WithdrawRaceHandlerDeps {
  storage: WithdrawalStorage
  tracker: WithdrawalTrackingService
}

/**
 * Dispatch a race-terminal event to the right writeback for a withdraw row.
 * No-op if `originalTxHash` doesn't correspond to a known withdraw row (the
 * race was for a send/paylink — not our domain). Caller filters at the
 * subscriber level to avoid the lookup, but this guard is defense-in-depth.
 */
export async function handleWithdrawRaceTerminal(
  event: { originalTxHash: string; record: TxRaceRecord },
  deps: WithdrawRaceHandlerDeps,
): Promise<void> {
  // Defensively await `storage.load()` before probing the L2-hash
  // index. The boot subscriber is registered shortly
  // before `withdrawalStorage.load()` resolves; a poll tick that fires
  // during the load gap previously no-op'd because the in-memory index
  // was empty. `load()` is cheap on subsequent calls (the underlying
  // store caches its read), so paying it on every event handles the
  // boot race + any later mid-session reload (account swap) for free.
  try {
    await deps.storage.load()
  } catch (err) {
    logger.warn(
      `[withdrawRaceHandlers] storage.load() failed; proceeding with possibly-stale index:`,
      err,
    )
  }
  const withdrawal = deps.storage.getByL2TxHash(event.originalTxHash)
  if (!withdrawal) return

  const terminal = event.record.terminalState
  if (!terminal) return

  switch (terminal) {
    case "mined-as-replacement":
      try {
        await deps.storage.cancelByLocalId(withdrawal.localId, "via-on-chain-race")
      } catch (err) {
        logger.warn(
          `[withdrawRaceHandlers] cancelByLocalId failed for ${withdrawal.localId}:`,
          err,
        )
      }
      return

    case "mined-as-original":
    case "already-mined-skip":
      // Race didn't win (or never started) — proceed to watch the L1
      // finalization. The tracker is idempotent on already-armed records; the
      // in-flight hook's race-in-prep gate already skipped its own watch, so
      // this call is the authoritative one.
      try {
        await deps.tracker.watch(withdrawal)
      } catch (err) {
        logger.warn(
          `[withdrawRaceHandlers] tracker.watch failed for ${withdrawal.localId}:`,
          err,
        )
      }
      return

    case "both-failed":
      try {
        // Thread the record's epoch so a post-reorg-demote patch isn't fenced as stale.
        await deps.storage.patch(withdrawal.localId, {
          phase: "failed",
          error: "Cancellation failed and original tx did not mine",
          reorgEpoch: withdrawal.reorgEpoch,
        })
      } catch (err) {
        logger.warn(
          `[withdrawRaceHandlers] both-failed patch failed for ${withdrawal.localId}:`,
          err,
        )
      }
      return

    case "submit-error":
      // Replacement tx never reached the mempool. Original may still mine
      // and the existing polling loop keeps tracking it. No writeback here.
      return

    default:
      // Defense-in-depth: log unrecognized terminal states so a future
      // expansion of TxRaceTerminalState surfaces here rather than
      // silently skipping a real outcome.
      logger.warn(
        `[withdrawRaceHandlers] unhandled terminal state '${terminal}' for ${withdrawal.localId}`,
      )
      return
  }
}

/**
 * Pretty alias for the activity-tab side that resolves the in-flight
 * withdrawal record by L2 hash. Kept as a helper so the handler stays a
 * pure dispatcher and the lookup is testable independently.
 */
export function findWithdrawalByL2Hash(
  l2TxHash: string,
  storage: WithdrawalStorage,
): WithdrawalRecord | null {
  return storage.getByL2TxHash(l2TxHash)
}

/**
 * Dispatch already-terminal race records through
 * the handler at boot. Extracted from `app/_layout.tsx` so the replay logic
 * is independently testable (the boot wiring is a thin shell around it).
 *
 * `records` is typically `raceStorage.list().filter((r) => r.terminalState !== undefined)`.
 * `cancelled` lets the caller abort mid-replay if the host effect tears down.
 *
 * Idempotent — handlers guard against re-fire (cancelByLocalId returns the
 * existing record when phase is already failed+cancelReason; tracker.watch
 * dedupes; patch is a no-op for matching state).
 */
export async function replayTerminalRaceRecords(
  records: TxRaceRecord[],
  deps: WithdrawRaceHandlerDeps,
  cancelled: () => boolean = () => false,
): Promise<void> {
  for (const record of records) {
    if (cancelled()) return
    try {
      await handleWithdrawRaceTerminal(
        { originalTxHash: record.originalTxHash, record },
        deps,
      )
    } catch (err) {
      logger.warn("[withdrawRaceHandlers] replay threw:", err)
    }
  }
}
