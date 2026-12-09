import type { Pace } from "@obsidion/core/cadence"
import { startRuntime, task, type Task } from "../runtime/runtime"
import type { Service } from "../runtime/service"
import type { Database } from "../store/database"
import { derived, type ReadonlyStore, type Store } from "../store/store"
import type { Leaving, WalletPlatform } from "./page"

/** A shutdown's tries: the first, then retries 0.5, 1 and 2 s apart before the page shows stuck. */
const BACKOFF = { baseMs: 500, maxMs: 2_000, tries: 4 }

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
 * page. It runs while `leaving` is `stopping`. A failed stop retries on the Runtime's backoff,
 * and the last try's failure sets `stuck` and is reported with a retry, which sets `stopping`
 * again.
 */
export function pageLeave(deps: {
  leaving: Store<Leaving>
  stopPxe: () => Promise<void>
  platform: Pick<WalletPlatform, "navigation" | "errors">
}): Task {
  const { leaving, platform } = deps
  return task("pageLeave", {
    needs: {},
    when: derived([leaving], (l) => l === "stopping"),
    every: "once",
    backoff: {
      ...BACKOFF,
      // The failed run leaves the task unfinished, so `stopping` again runs it again.
      giveUp(e) {
        leaving.set("stuck")
        platform.errors.logoutFailed(e, () => leaving.set("stopping"))
      },
    },
    run: async () => {
      await deps.stopPxe()
      await platform.navigation.leavePage()
    },
  })
}

/**
 * The page's own tasks, on a runtime beside every session's: the page's exit outlives the session
 * it stops. The page has no boot order, so no task waits for a milestone. The document's unload
 * ends the runtime; `stop` ends it sooner, for a host that opens the page's tasks again.
 */
export function openPageTasks(deps: {
  database: Database
  leaving: Store<Leaving>
  stopPxe: () => Promise<void>
  platform: Pick<WalletPlatform, "navigation" | "errors" | "startedAt">
  visible: ReadonlyStore<boolean>
  pace: Pace
  now: () => number
}): { tasks: { leave: Task }; wake(task: Task): Promise<void>; stop(): void } {
  const leave = pageLeave(deps)
  const runtime = startRuntime([leave], {
    db: deps.database,
    milestones: { after: async () => true, reached: () => true },
    visible: deps.visible,
    pace: deps.pace,
    now: deps.now,
    sinceLoad: () => deps.now() - deps.platform.startedAt,
  })
  return { tasks: { leave }, wake: runtime.wake, stop: runtime.stop }
}
