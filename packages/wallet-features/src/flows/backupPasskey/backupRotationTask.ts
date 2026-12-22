import { WalletError } from "@obsidion/core/errors"
import {
  createKeyedTurn,
  derived,
  firstPasskeyRequired,
  keyedService,
  operationIndex,
  ownedRotations,
  recordMoved,
  RESUME_POLL_MS,
  RESUME_POLL_SOON_MS,
  resumeAnswer,
  resumeDue,
  resumeKey,
  resumeRotation,
  retryMove,
  rotationDrives,
  rotationPollMs,
  rotationPolls,
  rotationRuns,
  rotationsDue,
  task,
  within,
  type BackupRotationRecord,
  type BackupRotations,
  type FlowResult,
  type KeyedService,
  type Operations,
  type ReadonlyStore,
  type ResumeAnswer,
  type RotationDrive,
  type Service,
  type ServiceStatus,
  type Session,
  type Task,
} from "@obsidion/front-core/headless"
import type { Address } from "viem"
import { warnFailure } from "./backupFailure"
import type { BackupFlowDeps } from "./backupFlowDeps"

export interface BackupRotationWork {
  task: Task
  drives: ReadonlyStore<ReadonlyMap<string, RotationDrive>>
  deps: KeyedService<[owner: string], BackupFlowDeps>
  account: Service<unknown>
  approve(owner: string, signal: AbortSignal): Promise<FlowResult>
  retry(owner: string, signal: AbortSignal): Promise<FlowResult>
  check(owner: string): void
}

export const rotationDepsRead = (
  account: ServiceStatus,
  deps: ServiceStatus,
): { status: ServiceStatus; retries: "account" | "deps" } =>
  account === "failed"
    ? { status: "failed", retries: "account" }
    : { status: deps, retries: "deps" }

export function backupRotationWork({
  rotations,
  operations,
  identity,
  wallet,
  contractService,
  account,
  session,
  wake,
  now,
}: {
  rotations: BackupRotations
  operations: Pick<Operations, "view">
  identity: ReadonlyStore<{ value: { address: string } | null }>
  wallet: Service<unknown>
  contractService: Service<unknown>
  account: Service<unknown>
  session: ReadonlyStore<Session | null>
  wake(task: Task): Promise<void>
  now(): number
}): { work: BackupRotationWork; resumeKeys: ReadonlyStore<string> } {
  const runs = rotationRuns()
  const owned = ownedRotations(rotations, identity)
  const ops = derived([operations.view], ({ records }) => operationIndex(records))
  const drives = rotationDrives(owned, runs.view, ops)
  const turn = createKeyedTurn()
  const deps = keyedService(
    "backupFlowDeps",
    {
      from: [wallet, contractService, account],
      when: derived([session], (opened) => opened !== null),
      retry: "manual",
      key: (owner: string) => [owner.toLowerCase()],
    },
    ([owner]: [string]) => {
      const opened = session.get()
      if (!opened) throw new WalletError("invariant", "backup flow deps before the session opened")
      return opened.backupPasskeyDeps.flow({ session: opened, owner: owner as Address })
    },
  )
  const answer = (owner: string, drive: RotationDrive, rechecked: boolean, resume?: ResumeAnswer) =>
    runs.apply(owner, {
      type: "answered",
      attemptId: drive.record.attemptId,
      key: resumeKey(drive.record, ops.get()),
      rechecked,
      at: now(),
      ...(resume && { resume }),
    })

  const resume = (owner: string, signal: AbortSignal) => {
    const resumed = turn(owner, async () => {
      if (signal.aborted) throw new WalletError("aborted", "backup rotation resume aborted")
      const drive = drives.get().get(owner)
      if (!drive) return
      const rechecked = drive.rechecking === true
      try {
        const flow = await deps(drive.record.owner).ready(signal)
        answer(
          owner,
          drive,
          rechecked,
          resumeAnswer(await resumeRotation(flow, drive.record, { signal })),
        )
      } catch (err) {
        if (signal.aborted) throw err
        if (recordMoved(err)) return answer(owner, drive, rechecked)
        warnFailure("resume failed", err)
        answer(owner, drive, rechecked, { error: err })
        if (!firstPasskeyRequired(err)) throw err
      }
    })
    return within(resumed, "backup rotation resume", { signal })
  }

  const rotationTask = task("backupRotation", {
    needs: { wallet, contractService, account },
    after: { firstBalance: true },
    when: derived([drives], rotationsDue),
    every: RESUME_POLL_MS,
    whenHidden: RESUME_POLL_SOON_MS,
    backoff: { baseMs: RESUME_POLL_MS, maxMs: RESUME_POLL_MS },
    async run({ signal, woken }) {
      let failed: unknown
      for (const [owner, drive] of drives.get()) {
        if (!resumeDue(drive) && (woken || !rotationPolls(drive))) continue
        try {
          await resume(owner, signal)
        } catch (err) {
          if (signal.aborted) throw err
          failed ??= err
        }
      }
      if (failed !== undefined) throw failed
      return { nextMs: rotationPollMs(drives.get()) }
    },
  })

  const userStep = (
    owner: string,
    signal: AbortSignal,
    step: (flow: BackupFlowDeps, record: BackupRotationRecord) => Promise<FlowResult>,
  ) => {
    const key = owner.toLowerCase()
    const stepped = turn(key, async () => {
      if (signal.aborted) throw new WalletError("aborted", "backup rotation step aborted")
      const drive = drives.get().get(key)
      if (!drive) throw new WalletError("backupPasskey.attemptGone", "nothing to drive")
      runs.apply(key, { type: "step", on: true })
      try {
        const result = await step(await deps(drive.record.owner).ready(signal), drive.record)
        answer(key, drive, false, resumeAnswer(result))
        runs.apply(key, { type: "step", on: false })
        return result
      } catch (err) {
        runs.apply(key, { type: "step", on: false, failed: true })
        void wake(rotationTask)
        throw err
      }
    })
    return within(stepped, "backup rotation step", { signal })
  }

  return {
    work: {
      task: rotationTask,
      drives,
      deps,
      account,
      approve: (owner, signal) =>
        userStep(owner, signal, (flow, record) =>
          resumeRotation(flow, record, { prompt: true, signal }),
        ),
      retry: (owner, signal) =>
        userStep(owner, signal, (flow, record) => retryMove(flow, record, { signal })),
      check(owner) {
        runs.apply(owner, { type: "recheck" })
        void wake(rotationTask)
      },
    },
    resumeKeys: derived([owned, ops], (records, index) =>
      records
        .map((record) => `${record.owner.toLowerCase()}:${resumeKey(record, index)}`)
        .join(","),
    ),
  }
}

declare module "@obsidion/front-core/headless" {
  interface SessionParts {
    backupRotation: BackupRotationWork | null
  }
}
