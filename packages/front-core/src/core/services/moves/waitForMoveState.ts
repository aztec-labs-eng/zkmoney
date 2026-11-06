import { within } from "../../../engine/runtime"
import { selectMoveState } from "../../../engine/moveState"
import type { MoveState, MoveStateKind } from "../../../engine/moveState"
import type { Moves } from "./types"

/**
 * Resolves with the move's state once it reads `kind`, or once it settles first. Ends on `ms` or
 * `signal` as `within` does.
 */
export function waitForMoveState(
  moves: Pick<Moves, "records" | "withdrawals">,
  id: string,
  kind: MoveStateKind,
  opts: { ms?: number; signal?: AbortSignal; now?: () => number },
): Promise<MoveState> {
  const now = opts.now ?? Date.now
  const offs: (() => void)[] = []
  const reached = new Promise<MoveState>((resolve) => {
    const check = () => {
      const move = moves.records.get().records.find((r) => r.id === id)
      const withdrawal = moves.withdrawals.get().records.find((r) => r.localId === id)
      if (!move) return
      const state = selectMoveState(move, withdrawal, now())
      const settled = state.kind === "done" || state.kind === "failed" || state.kind === "recovered"
      if (state.kind === kind || settled) resolve(state)
    }
    offs.push(moves.records.subscribe(check), moves.withdrawals.subscribe(check))
    check()
  })
  return within(reached, `move ${id} ${kind}`, opts).finally(() => {
    for (const off of offs) off()
  })
}
