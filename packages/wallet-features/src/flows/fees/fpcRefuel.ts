import {
  clockPasses,
  memoryStore,
  type FpcRefuel,
  type FpcRefuelCursors,
  task,
  type Prover,
  type ReadonlyStore,
  type Service,
  type Store,
  type Task,
} from "@obsidion/front-core/headless"
import type { FpcRefuelTarget } from "@obsidion/sdk"

export const REFUEL_COOLDOWN_MS = 60_000

export interface FeeWork {
  refuels: Task
  oweFpcRefuel(fpc: FpcRefuelTarget): void
}

export interface FeesPage {
  fpcRefuel: Service<FpcRefuel>
  fpcRefuelCursors: FpcRefuelCursors
  prover: Pick<Prover, "runBackground">
  now: () => number
  seconds: ReadonlyStore<number>
}

export function feeWork(page: FeesPage): FeeWork {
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

export function fpcRefuels(deps: {
  owed: Store<ReadonlyMap<string, FpcRefuelTarget>>
  refuel: Service<FpcRefuel>
  cursors: FpcRefuelCursors
  prover: Pick<Prover, "runBackground">
  now: () => number
  seconds: ReadonlyStore<number>
}): Task {
  const { owed } = deps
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
          await deps.prover.runBackground(async () => {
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
