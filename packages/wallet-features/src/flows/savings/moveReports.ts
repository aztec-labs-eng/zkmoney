import type { DeploymentHoldings } from "@obsidion/core/oxide"
import {
  task,
  type MoveRecord,
  type MoveStore,
  type PlatformTelemetry,
  type QueryEntry,
  type Task,
} from "@obsidion/front-core/headless"

export const SAVINGS_MOVE_COMPLETED = "savings_move_completed"

const vaultOf = (move: Pick<MoveRecord, "holdingId">, sky: ReadonlySet<string>) =>
  sky.has(move.holdingId) ? "sky" : move.holdingId

const landedMoves = (records: readonly MoveRecord[], since: number) =>
  records.filter(
    (move) =>
      move.phase === "claimed" &&
      move.quote !== undefined &&
      move.intoHoldingId === undefined &&
      move.endTime !== undefined &&
      move.endTime >= since,
  )

export function moveReports({
  moves,
  holdings,
  telemetry,
  now,
}: {
  moves: Pick<MoveStore, "view">
  holdings: Pick<QueryEntry<DeploymentHoldings>, "read">
  telemetry: Pick<PlatformTelemetry, "event">
  now: () => number
}): Task {
  const since = now()
  const reported = new Set<string>()
  return task("moveReports", {
    needs: {},
    on: { view: moves.view },
    every: "once",
    run: async ({ view: { records } }) => {
      const landed = landedMoves(records, since).filter((move) => !reported.has(move.id))
      if (landed.length === 0) return
      const deployed = (await holdings.read()).holdings
      const sky = new Set(deployed.filter((h) => h.rail === "skyEscrow").map((h) => h.id))
      for (const move of landed) {
        reported.add(move.id)
        telemetry.event(SAVINGS_MOVE_COMPLETED, {
          direction: move.direction,
          vault: vaultOf(move, sky),
        })
      }
    },
  })
}
