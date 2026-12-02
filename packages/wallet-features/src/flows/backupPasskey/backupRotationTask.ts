/**
 * The session's saved backup-passkey rotations, moved on for as long as the session lives: the Task
 * that resumes each record the account owns, the steps the user's taps run in the record's turn,
 * and the flow's dependencies that both build over.
 */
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
  RotationFlowError,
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
  /** Each owned record with what this page knows of it, by lowercased owner. */
  drives: ReadonlyStore<ReadonlyMap<string, RotationDrive>>
  /** The rotation flow's dependencies for an owner: one build serves the Task and the sheet. */
  deps: KeyedService<[owner: string], BackupFlowDeps>
  /** The account's unlock, which the dependencies build over; the sheet retries a failed one. */
  account: Service<unknown>
  /**
   * Runs the record's next step, which may prompt for the passkey a chunk's send needs, in the
   * record's turn. `signal` aborts when the tapping screen closes, so no prompt arrives after it.
   */
  approve(owner: string, signal: AbortSignal): Promise<FlowResult>
  /** Runs the move again after a declined prompt or a pause, in the record's turn; it may prompt. */
  retry(owner: string, signal: AbortSignal): Promise<FlowResult>
  /** The user's recheck: the record is resumed again, and shows it until that resume answers. */
  check(owner: string): void
}

/**
 * How the sheet reads the flow's dependencies for a record: an account that failed to unlock is
 * their failure, and Try again retries the account; otherwise their own build's status.
 */
export const rotationDepsRead = (
  account: ServiceStatus,
  deps: ServiceStatus,
): { status: ServiceStatus; retries: "account" | "deps" } =>
  account === "failed"
    ? { status: "failed", retries: "account" }
    : { status: deps, retries: "deps" }

/**
 * The work over the account's records. A resume never asks for a passkey; `approve` and `retry`, which
 * do, run only from the user's tap. Each record has one turn, which its resumes and the user's steps
 * take in order.
 */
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
  /** The session's Operations, which hold the state of each funding the records name. */
  operations: Pick<Operations, "view">
  /** The account's identity: its records are the ones driven. */
  identity: ReadonlyStore<{ value: { address: string } | null }>
  wallet: Service<unknown>
  contractService: Service<unknown>
  /** The account's: unlocked while ready. */
  account: Service<unknown>
  /** The session the flow's dependencies build over, once `openSession` has built it. */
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
      // `when` builds only once the session is open.
      if (!opened) throw new WalletError("invariant", "backup flow deps before the session opened")
      // In the record's casing, which the flow keeps.
      return opened.backupPasskeyDeps.flow({ session: opened, owner: owner as Address })
    },
  )
  /** The answer the resume of `drive` gives, for the record as the resume found it. */
  const answer = (owner: string, drive: RotationDrive, rechecked: boolean, resume?: ResumeAnswer) =>
    runs.apply(owner, {
      type: "answered",
      attemptId: drive.record.attemptId,
      key: resumeKey(drive.record, ops.get()),
      rechecked,
      at: now(),
      ...(resume && { resume }),
    })

  /** Resumes the record as it reads at the start of its turn; one that failed is reported and thrown. */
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
      // A woken run resumes the records with no answer for their key or a recheck waiting; one on
      // the cadence resumes the records whose answer polls too.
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
      // The Runtime's backoff runs a failed resume again.
      if (failed !== undefined) throw failed
      return { nextMs: rotationPollMs(drives.get()) }
    },
  })

  /** Runs `step` over the record in its turn; a failed one leaves the Task to resume what it left. */
  const userStep = (
    owner: string,
    signal: AbortSignal,
    step: (flow: BackupFlowDeps, record: BackupRotationRecord) => Promise<FlowResult>,
  ) => {
    const key = owner.toLowerCase()
    const stepped = turn(key, async () => {
      if (signal.aborted) throw new WalletError("aborted", "backup rotation step aborted")
      const drive = drives.get().get(key)
      if (!drive) throw new RotationFlowError("gone", "nothing to drive")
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
    /** Every owned record's resume key, its fundings joined to the Operations: a change wakes the Task. */
    resumeKeys: derived([owned, ops], (records, index) =>
      records
        .map((record) => `${record.owner.toLowerCase()}:${resumeKey(record, index)}`)
        .join(","),
    ),
  }
}

declare module "@obsidion/front-core/headless" {
  interface SessionParts {
    /** The session's saved rotations, moved on by its Task; a visitor has none. */
    backupRotation: BackupRotationWork | null
  }
}
