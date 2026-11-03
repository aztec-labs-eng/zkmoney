import { within } from "../../../engine/runtime"
import { selectPositionMoveState } from "../../../engine/positionMoveState"
import type { PositionMoveState, PositionMoveStateKind } from "../../../engine/positionMoveState"
import type { Positions } from "./types"

/**
 * Resolves with the move's state once it reads `kind`, or once it settles first. Ends on `ms` or
 * `signal` as `within` does.
 */
export function waitForMoveState(
  positions: Pick<Positions, "moves" | "withdrawals">,
  id: string,
  kind: PositionMoveStateKind,
  opts: { ms?: number; signal?: AbortSignal; now?: () => number },
): Promise<PositionMoveState> {
  const now = opts.now ?? Date.now
  const offs: (() => void)[] = []
  const reached = new Promise<PositionMoveState>((resolve) => {
    const check = () => {
      const move = positions.moves.get().records.find((r) => r.id === id)
      const withdrawal = positions.withdrawals.get().records.find((r) => r.localId === id)
      if (!move || !withdrawal) return
      const state = selectPositionMoveState(move, withdrawal, now())
      if (state.kind === kind || state.kind === "done" || state.kind === "failed") resolve(state)
    }
    offs.push(positions.moves.subscribe(check), positions.withdrawals.subscribe(check))
    check()
  })
  return within(reached, `position move ${id} ${kind}`, opts).finally(() => {
    for (const off of offs) off()
  })
}
