/**
 * ClaimFPC top-up. A sponsored flow owes its sponsor FPC a refuel check (`Session.oweFpcRefuel`);
 * the session's refuel task runs the checks as background proofs, so none starts while a user flow
 * runs and a user flow waits out one in flight.
 */
import { createPublicClient } from "viem"
import {
  service,
  task,
  type Prover,
  type Service,
  type ServiceInput,
  type Store,
  type Task,
} from "@obsidion/front-core"
import { FpcRefuelService, type FpcRefuelTarget, type ObsidionWallet } from "@obsidion/sdk"
import { l1ChainFor, l1Transport, type WebWalletConfig } from "../../config/env"

/** The least time between two checks: the flows owing one meanwhile share the next. */
export const REFUEL_COOLDOWN_MS = 60_000

/** The page's refuel check over its wallet. */
export const pageFpcRefuel = (
  wallet: ServiceInput<ObsidionWallet>,
  config: WebWalletConfig,
): Service<FpcRefuelService> =>
  service(
    "fpcRefuel",
    { from: [wallet], retry: "manual" },
    async ([w]) =>
      new FpcRefuelService(
        w,
        w.node,
        createPublicClient({ chain: l1ChainFor(config.l1ChainId), transport: l1Transport(config) }),
        { threshold: config.fpcRefuelThreshold },
      ),
  )

/** Ends after the cooldown, or at once when `signal` aborts. A timer: no chain change ends it. */
const cooldown = (signal: AbortSignal) =>
  new Promise<void>((resolve) => {
    const timer = setTimeout(resolve, REFUEL_COOLDOWN_MS)
    signal.addEventListener("abort", () => (clearTimeout(timer), resolve()), { once: true })
  })

/** The task that runs the refuel checks a session owes, each FPC once per run. */
export function fpcRefuels(deps: {
  owed: Store<ReadonlyMap<string, FpcRefuelTarget>>
  refuel: ServiceInput<Pick<FpcRefuelService, "refuel">>
  prover: Pick<Prover, "runBackground">
}): Task {
  const { owed } = deps
  return task("fpcRefuel", {
    needs: { refuel: deps.refuel },
    every: "once",
    async run({ refuel, signal }) {
      if (owed.get().size === 0) return
      const checked = new Set<string>()
      const next = () =>
        [...owed.get().values()].find((fpc) => !checked.has(fpc.address.toString()))
      try {
        // One background proof per check, so a user flow waits for the check in flight only.
        while (!signal.aborted && next()) {
          await deps.prover.runBackground(async () => {
            // Read once the prover is free: an FPC owed meanwhile joins this run. An FPC stays
            // owed until its check ends, so a failed check leaves the rest owed.
            const fpc = signal.aborted ? undefined : next()
            if (!fpc) return
            checked.add(fpc.address.toString())
            await refuel.refuel(fpc)
            const rest = new Map(owed.get())
            rest.delete(fpc.address.toString())
            owed.set(rest)
          })
        }
      } finally {
        await cooldown(signal)
      }
    },
  })
}
