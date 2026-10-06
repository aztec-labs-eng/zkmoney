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

/** The first line of a refusal, short enough for a row. */
export function claimRefusalMessage(error: unknown): string {
  const text = error instanceof Error ? error.message : String(error)
  const line = text
    .split("\n")[0]
    .replace(/^Error:\s*/, "")
    .trim()
  return line.length > 160 ? `${line.slice(0, 157)}…` : line
}

/**
 * One pass over every pending move: adopt the ones only the burn records know, then find and claim
 * each one's deposit. A burn that failed is left alone; it funded nothing. Each pass leaves what it
 * found on the record, so a row can say why the move still waits.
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
    const lastCheck = {
      at: now(),
      message: claimError
        ? `claim refused: ${claimRefusalMessage(claimError)}`
        : move.deposit?.claimed
        ? "claimed"
        : move.deposit
        ? "deposit found, claim pending"
        : `no deposit on the destination portal yet, searched to block ${
            move.depositScanFrom ?? record.depositScanFrom ?? "0"
          }`,
    }
    await store.put({
      ...record,
      ...move,
      lastCheck,
      ...(move.deposit?.claimed ? { endTime: now() } : {}),
    })
  }
}
