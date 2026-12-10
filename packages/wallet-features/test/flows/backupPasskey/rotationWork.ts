/** The saved rotations' Task over a real rotations store, run by a session's runtime. */
import { createPace, type Pace } from "@obsidion/core/cadence"
import {
  createOperations,
  memoryBackend,
  memoryStore,
  openDatabase,
  startRuntime,
  type BackupRotations,
  type Operations,
  type Service,
  type Session,
} from "@obsidion/front-core/headless"
import { vi } from "vitest"
import { later, sessions } from "../../../../front-core/test/engine/taskTable"
import type { BackupFlowDeps } from "../../../src/flows/backupPasskey/backupFlowDeps"
import { backupRotationWork } from "../../../src/flows/backupPasskey/backupRotationTask"

/**
 * The work over `rotations` for the account at `address`, its flow over `deps`, as the session's
 * front builds it: its services ready, its runtime started, and the session open. `pace` is the
 * runtime's, so one capped at 0 resumes a polled record as soon as a run ends. `account` is the
 * account's unlock in place of one that is ready once built. `operations` are the session's, the
 * flow's own by default, else an empty store's.
 */
export function rotationWork(
  rotations: BackupRotations,
  deps: BackupFlowDeps,
  {
    address,
    pace = createPace(),
    built = true,
    account: unlocked,
    operations = deps.operations ??
      createOperations({ db: openDatabase(memoryBackend()), now: () => 0 }),
  }: {
    address: string
    pace?: Pace
    built?: boolean
    account?: Service<unknown>
    operations?: Pick<Operations, "view">
  },
) {
  const wallet = later<object>("wallet")
  const contractService = later<object>("contractService")
  const account = later<object>("account")
  const identity = memoryStore<{ value: { address: string } | null }>({ value: { address } })
  const flow = vi.fn(async () => deps)
  // The one part of the session the flow's deps are built from.
  const opened = { backupPasskeyDeps: { flow } } as unknown as Session
  const session = memoryStore<Session | null>(null)
  let runtime: ReturnType<typeof startRuntime> | undefined
  const runs = sessions((tasks, given) => (runtime = startRuntime(tasks, { ...given, pace })))
  const wake = (task: Parameters<ReturnType<typeof startRuntime>["wake"]>[0]) => runtime!.wake(task)
  const { work, resumeKeys } = backupRotationWork({
    rotations,
    operations,
    identity,
    wallet: wallet.service,
    contractService: contractService.service,
    account: unlocked ?? account.service,
    session: session.readonly,
    wake,
    now: () => Date.now(),
  })
  runs.tasks.push(work.task)
  const build = () => {
    wallet.ready({})
    contractService.ready({})
    account.ready({})
  }
  runs.start()
  // As the front's `started`: the session is open, and a record's new key wakes the Task.
  session.set(opened)
  const unwatch = resumeKeys.subscribe(() => void wake(work.task))
  if (built) build()
  return {
    work,
    runs,
    flow,
    identity,
    wallet,
    build,
    wake: () => wake(work.task),
    /** The record's drive, by its owner in any case. */
    drive: (owner: string) => work.drives.get().get(owner.toLowerCase()),
    end: () => {
      unwatch()
      runs.end()
      work.deps.close()
    },
  }
}
