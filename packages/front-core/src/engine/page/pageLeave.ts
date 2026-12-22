import type { Pace } from "@obsidion/core/cadence"
import { startRuntime, task, type Task } from "../runtime/runtime"
import type { Service } from "../runtime/service"
import type { Database } from "../store/database"
import { derived, type ReadonlyStore, type Store } from "../store/store"
import type { Leaving, WalletPlatform } from "./page"

const BACKOFF = { baseMs: 500, maxMs: 2_000, tries: 4 }

export async function stopPageWallet({
  wallet,
}: {
  wallet: Service<{ pxe: { stop(): Promise<void> } }>
}) {
  if (wallet.get().status === "ready") await (await wallet.ready()).pxe.stop()
}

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
