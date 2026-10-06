import {
  isSavingsMovePending,
  savingsMoveOfWithdrawal,
  settleSavingsMove,
  type SavingsMoveSettleDeps,
} from "../../../oxide/savingsMoves"
import type { WithdrawalRecord } from "../bridge/types"
import type { SavingsMoveStorage } from "./SavingsMoveStorage"
import type { SavingsMoveRecord } from "./types"

/** Burns with Sky meta the store does not know: a rescan rebuilt them, or a reload cut the move short. */
export async function adoptSavingsMoves(
  store: SavingsMoveStorage,
  withdrawals: WithdrawalRecord[],
): Promise<SavingsMoveRecord[]> {
  const adopted: SavingsMoveRecord[] = []
  for (const record of withdrawals) {
    if (record.phase === "failed" || store.get(record.localId)) continue
    const move = savingsMoveOfWithdrawal(record)
    if (!move) continue
    adopted.push(await store.put({ ...move, startTime: record.startTime }))
  }
  return adopted
}

/**
 * One pass over every pending move: adopt the ones only the burn records know, then find and claim
 * each one's deposit. A burn that failed is left alone; it funded nothing.
 */
export async function settleSavingsMoves(
  store: SavingsMoveStorage,
  deps: SavingsMoveSettleDeps,
  withdrawals: WithdrawalRecord[] = [],
  /** A found deposit the claim refused; the next pass tries again. */
  onClaimError: (move: SavingsMoveRecord, error: unknown) => void = () => {},
  now: () => number = Date.now,
): Promise<void> {
  await store.load()
  await adoptSavingsMoves(store, withdrawals)
  for (const record of store.list()) {
    if (!isSavingsMovePending(record)) continue
    if (withdrawals.find((w) => w.localId === record.withdrawalLocalId)?.phase === "failed")
      continue
    const { move, claimError } = await settleSavingsMove(record, deps)
    if (claimError) onClaimError(record, claimError)
    if (move === record) continue
    await store.put({ ...record, ...move, ...(move.deposit?.claimed ? { endTime: now() } : {}) })
  }
}
