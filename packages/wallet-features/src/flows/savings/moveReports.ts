/** Analytics a session owes from its Savings moves: one event per landed move of this device. */
import type { DeploymentHoldings } from "@obsidion/core/oxide"
import {
  task,
  type MoveRecord,
  type MoveStore,
  type PlatformTelemetry,
  type QueryEntry,
  type Task,
} from "@obsidion/front-core/headless"

/**
 * Sent once per move into or out of Savings that landed. It ties the move to a device and a
 * platform, and carries no amount: the chain already gives the counts and the volume.
 */
export const SAVINGS_MOVE_COMPLETED = "savings_move_completed"

/** Sky's savings under one name, since its feature id differs per deployment; a vault by its id. */
const vaultOf = (move: Pick<MoveRecord, "holdingId">, sky: ReadonlySet<string>) =>
  sky.has(move.holdingId) ? "sky" : move.holdingId

/**
 * The moves in `records` that this device built, holding their quote, and that landed at or after
 * `since`. A move rebuilt from its burn on chain has no quote, and a swap between vaults is left
 * out.
 */
const landedMoves = (records: readonly MoveRecord[], since: number) =>
  records.filter(
    (move) =>
      move.phase === "claimed" &&
      move.quote !== undefined &&
      move.intoHoldingId === undefined &&
      move.endTime !== undefined &&
      move.endTime >= since,
  )

/**
 * Reports each move that lands while the session runs, once. A move claimed before the session
 * began is never reported, whether or not an earlier session reported it, and neither is one
 * claimed while consent is off.
 */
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
