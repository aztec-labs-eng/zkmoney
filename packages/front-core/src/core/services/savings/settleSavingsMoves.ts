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

const laterBlock = (a?: string, b?: string): string | undefined =>
  a === undefined ? b : b === undefined ? a : BigInt(a) > BigInt(b) ? a : b

/** The pass running on each store, so a caller during a pass joins it. */
const passes = new WeakMap<SavingsMoveStorage, Promise<void>>()

/**
 * One pass over every pending move: adopt the ones only the burn records know, then find and claim
 * each one's deposit. A burn that failed is left alone; it funded nothing. Each pass leaves what it
 * found on the record, so a row can say why the move still waits. One pass runs per store at a time.
 */
export interface SavingsSettleDeps extends SavingsMoveSettleDeps {
  /** The vault's value of `shares`, to fix a landed deposit's cost basis; absent, no basis is kept. */
  priceShares?: (shares: bigint) => Promise<bigint>
}

export function settleSavingsMoves(
  store: SavingsMoveStorage,
  deps: SavingsSettleDeps,
  withdrawals: WithdrawalRecord[] = [],
  /** A found deposit the claim refused; the next pass tries again. */
  onClaimError: (move: SavingsMoveRecord, error: unknown) => void = () => {},
  now: () => number = Date.now,
): Promise<void> {
  const running = passes.get(store)
  if (running) return running
  const pass = settlePass(store, deps, withdrawals, onClaimError, now).finally(() =>
    passes.delete(store),
  )
  passes.set(store, pass)
  return pass
}

async function settlePass(
  store: SavingsMoveStorage,
  deps: SavingsSettleDeps,
  withdrawals: WithdrawalRecord[],
  onClaimError: (move: SavingsMoveRecord, error: unknown) => void,
  now: () => number,
): Promise<void> {
  await store.load()
  await adoptSavingsMoves(store, withdrawals)
  for (const record of store.list()) {
    if (!isSavingsMovePending(record)) continue
    if (withdrawals.find((w) => w.localId === record.withdrawalLocalId)?.phase === "failed")
      continue
    const { move, claimError } = await settleSavingsMove(record, deps, record.startTime)
    if (claimError) onClaimError(record, claimError)
    // A claim another writer recorded meanwhile stands, and so does a later cursor: neither is
    // written back.
    const current = store.get(record.withdrawalLocalId) ?? record
    const deposit = current.deposit?.claimed ? current.deposit : move.deposit
    const depositScanFrom = laterBlock(current.depositScanFrom, move.depositScanFrom)
    // A move in's landed shares are priced once, when the deposit is first seen.
    const landedValue =
      current.landedValue ??
      (record.direction === "in" && deposit && deps.priceShares
        ? await deps.priceShares(BigInt(deposit.amount)).then(
            (value) => value.toString(),
            () => undefined,
          )
        : undefined)
    const lastCheck = {
      at: now(),
      message: deposit?.claimed
        ? "claimed"
        : claimError
        ? `claim refused: ${claimRefusalMessage(claimError)}`
        : deposit
        ? "deposit found, claim pending"
        : `no deposit on the destination portal yet, searched to block ${depositScanFrom ?? "0"}`,
    }
    await store.put({
      ...current,
      ...move,
      ...(deposit ? { deposit } : {}),
      ...(depositScanFrom !== undefined ? { depositScanFrom } : {}),
      ...(landedValue !== undefined ? { landedValue } : {}),
      lastCheck,
      ...(deposit?.claimed ? { endTime: current.endTime ?? now() } : {}),
    })
  }
}
