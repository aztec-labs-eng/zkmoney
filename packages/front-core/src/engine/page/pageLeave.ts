import type { Pace } from "@obsidion/core/cadence"
import { startRuntime, task, type Task } from "../runtime/runtime"
import type { Service } from "../runtime/service"
import type { Database } from "../store/database"
import { derived, type ReadonlyStore, type Store } from "../store/store"
import type { Leaving, WalletPlatform } from "./page"

/** A shutdown's tries: the first, then retries 0.5, 1 and 2 s apart before the page shows stuck. */
const TRIES = 4
const BACKOFF = { baseMs: 500, maxMs: 2_000 }

/** Stops the page's PXE, if it booted. */
export async function stopPageWallet({
  wallet,
}: {
  wallet: Service<{ pxe: { stop(): Promise<void> } }>
}) {
  if (wallet.get().status === "ready") await (await wallet.ready()).pxe.stop()
}

/**
 * The page's exit once a sign-out commits: it stops the PXE, which must release its OPFS handles
 * before the reload or the next document can race them while opening its store, then leaves the
 * page. It runs while `leaving` is `stopping`. A failed stop retries on the backoff, and the
 * last failure is reported with a retry, which sets `stopping` again, while the page shows no
 * route.
 */
export function pageLeave(deps: {
  leaving: Store<Leaving>
  stopPxe: () => Promise<void>
  platform: Pick<WalletPlatform, "navigation" | "errors">
}): Task {
  const { leaving, platform } = deps
  let failures = 0
  return task("pageLeave", {
    needs: {},
    when: derived([leaving], (l) => l === "stopping"),
    every: "once",
    backoff: BACKOFF,
    run: async () => {
      try {
        await deps.stopPxe()
      } catch (e) {
        if (++failures < TRIES) throw e
        failures = 0
        // Ends this run unfinished, so `stopping` again runs the task again.
        leaving.set("stuck")
        platform.errors.logoutFailed(e, () => leaving.set("stopping"))
        return
      }
      failures = 0
      await platform.navigation.leavePage()
    },
  })
}

/**
 * The page's own tasks, on a runtime beside every session's: the page's exit outlives the session
 * it stops. The page has no boot order, so no task waits for a milestone.
 */
export function openPageTasks(deps: {
  database: Database
  leaving: Store<Leaving>
  stopPxe: () => Promise<void>
  platform: Pick<WalletPlatform, "navigation" | "errors" | "startedAt">
  visible: ReadonlyStore<boolean>
  pace: Pace
  now: () => number
}): { tasks: { leave: Task }; wake(task: Task): Promise<void> } {
  const leave = pageLeave(deps)
  const runtime = startRuntime([leave], {
    db: deps.database,
    milestones: { after: async () => true, reached: () => true },
    visible: deps.visible,
    pace: deps.pace,
    now: deps.now,
    sinceLoad: () => deps.now() - deps.platform.startedAt,
  })
  return { tasks: { leave }, wake: runtime.wake }
}
