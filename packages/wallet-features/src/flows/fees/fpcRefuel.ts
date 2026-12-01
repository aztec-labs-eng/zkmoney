/**
 * ClaimFPC top-up. A sponsored flow owes its sponsor FPC a refuel check (`Session.oweFpcRefuel`);
 * the session's refuel task runs the checks as background proofs, so none starts while a user flow
 * runs and a user flow waits out one in flight.
 */
import {
  clockPasses,
  memoryStore,
  type FpcRefuelCursors,
  task,
  type Prover,
  type ReadonlyStore,
  type Service,
  type Store,
  type Task,
} from "@obsidion/front-core/headless"
import type { FpcRefuelService, FpcRefuelTarget } from "@obsidion/sdk"

/** The least time between two bursts of checks: the flows owing one meanwhile share the next. */
export const REFUEL_COOLDOWN_MS = 60_000

/** A session's refuel task, and the owe its sponsored flows call. */
export interface FeeWork {
  refuels: Task
  /** Owes the FPC that sponsored a flow a refuel check; the refuel task runs it. */
  oweFpcRefuel(fpc: FpcRefuelTarget): void
}

/**
 * What the refuel task reads of the front's page: its refuel check, the cursors where each FPC's
 * next check scans from, its prover and its clock.
 */
export interface FeesPage {
  fpcRefuel: Service<Pick<FpcRefuelService, "refuel">>
  fpcRefuelCursors: FpcRefuelCursors
  prover: Pick<Prover, "runBackground">
  now: () => number
  seconds: ReadonlyStore<number>
}

/** Builds a session's refuel task over the page's refuel check, prover and clock. */
export function feeWork(page: FeesPage): FeeWork {
  /** The FPCs this session's sponsored flows owe a refuel check, by address. */
  const owed = memoryStore<ReadonlyMap<string, FpcRefuelTarget>>(new Map())
  return {
    refuels: fpcRefuels({
      owed,
      refuel: page.fpcRefuel,
      cursors: page.fpcRefuelCursors,
      prover: page.prover,
      now: page.now,
      seconds: page.seconds,
    }),
    oweFpcRefuel(fpc) {
      owed.set(new Map(owed.get()).set(fpc.address.toString(), fpc))
    },
  }
}

/**
 * The task that runs the refuel checks a session owes. A burst checks each owed FPC once, then the
 * cooldown passes before the next burst. A run reads `owed` as it goes, and a change to it, the
 * task's own writes included, runs the task again once a clean run ends, so the burst and the
 * cooldown outlive a run. A failed check leaves its FPC owed for the next owe.
 */
export function fpcRefuels(deps: {
  owed: Store<ReadonlyMap<string, FpcRefuelTarget>>
  refuel: Service<Pick<FpcRefuelService, "refuel">>
  cursors: FpcRefuelCursors
  prover: Pick<Prover, "runBackground">
  now: () => number
  seconds: ReadonlyStore<number>
}): Task {
  const { owed } = deps
  /** The FPCs the open burst checked; undefined between bursts. */
  let burst: Set<string> | undefined
  let quietUntil = 0
  const next = (checked: Set<string>) =>
    [...owed.get().values()].find((fpc) => !checked.has(fpc.address.toString()))
  const close = () => {
    burst = undefined
    quietUntil = deps.now() + REFUEL_COOLDOWN_MS
  }
  return task("fpcRefuel", {
    needs: { refuel: deps.refuel },
    on: { owed },
    every: "once",
    async run({ refuel, signal }) {
      while (!signal.aborted) {
        if (!burst) {
          if (owed.get().size === 0) return
          await clockPasses(deps.seconds, quietUntil, signal)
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
            const key = fpc.address.toString()
            checked.add(key)
            const cursor = await deps.cursors.get(key)
            const reached = await refuel.refuel(fpc, cursor)
            if (reached) await deps.cursors.save(key, reached)
            const rest = new Map(owed.get())
            rest.delete(key)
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

declare module "@obsidion/front-core/headless" {
  interface SessionParts {
    oweFpcRefuel: (fpc: FpcRefuelTarget) => void
  }
}
