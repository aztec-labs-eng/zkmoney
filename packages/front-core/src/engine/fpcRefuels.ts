/**
 * ClaimFPC top-up. A sponsored flow owes its sponsor FPC a refuel check by adding it to `owed`;
 * the refuel task runs the checks as background proofs, so none starts while a user flow runs and
 * a user flow waits out one in flight.
 */
import type { FpcRefuelService, FpcRefuelTarget } from "@obsidion/sdk"
import type { Prover } from "./runtime/prover"
import { task, type Task } from "./runtime/runtime"
import type { Service } from "./runtime/service"
import type { Store } from "./store/store"

/** The least time between two bursts of checks: the flows owing one meanwhile share the next. */
export const REFUEL_COOLDOWN_MS = 60_000

/** Ends after `ms`, or at once when `signal` aborts. A timer: no chain change ends it. */
const quiet = (ms: number, signal: AbortSignal) =>
  new Promise<void>((resolve) => {
    if (ms <= 0) return resolve()
    const timer = setTimeout(resolve, ms)
    signal.addEventListener("abort", () => (clearTimeout(timer), resolve()), { once: true })
  })

/**
 * The task that runs the refuel checks a session owes. A burst checks each owed FPC once, then the
 * cooldown passes before the next burst. A run reads `owed` as it goes, and a change to it, the
 * task's own writes included, runs the task again once a clean run ends, so the burst and the
 * cooldown outlive a run. A failed check leaves its FPC owed for the next owe.
 */
export function fpcRefuels(deps: {
  owed: Store<ReadonlyMap<string, FpcRefuelTarget>>
  refuel: Service<Pick<FpcRefuelService, "refuel">>
  prover: Pick<Prover, "runBackground">
  now: () => number
}): Task {
  const { owed, now } = deps
  /** The FPCs the open burst checked; undefined between bursts. */
  let burst: Set<string> | undefined
  let quietUntil = 0
  const next = (checked: Set<string>) =>
    [...owed.get().values()].find((fpc) => !checked.has(fpc.address.toString()))
  const close = () => {
    burst = undefined
    quietUntil = now() + REFUEL_COOLDOWN_MS
  }
  return task("fpcRefuel", {
    needs: { refuel: deps.refuel },
    on: { owed },
    every: "once",
    async run({ refuel, signal }) {
      while (!signal.aborted) {
        if (!burst) {
          if (owed.get().size === 0) return
          await quiet(quietUntil - now(), signal)
          if (signal.aborted) return
          burst = new Set()
        }
        const checked = burst
        if (!next(checked)) {
          close()
          continue
        }
        try {
          // One background proof per check, so a user flow waits for the check in flight only.
          await deps.prover.runBackground(async () => {
            // Read once the prover is free: an FPC owed meanwhile joins this burst. An FPC stays
            // owed until its check ends, so a failed check leaves the rest owed.
            const fpc = signal.aborted ? undefined : next(checked)
            if (!fpc) return
            checked.add(fpc.address.toString())
            await refuel.refuel(fpc)
            const rest = new Map(owed.get())
            rest.delete(fpc.address.toString())
            owed.set(rest)
          })
        } catch (e) {
          close()
          throw e
        }
      }
    },
  })
}
