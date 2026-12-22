import type { FlowResult, FlowWait } from "../../core/rotation/backupRotationFlow"
import { WalletError } from "../errors"
import type { OperationIndex } from "../operations/operations"
import { derived, memoryStore, type ReadonlyStore } from "../store/store"
import type { BackupRotationRecord, BackupRotations } from "./backupRotations"
import { fundingState } from "./rotationTransition"

export const RESUME_POLL_MS = 15_000
export const RESUME_POLL_SOON_MS = 5_000

const USER_WAITS: ReadonlySet<FlowWait> = new Set(["funding", "approval", "declined"])

export interface ResumeAnswer {
  wait?: FlowWait
  watch?: true
  soon?: true
  error?: unknown
}

export interface RotationDrive {
  record: BackupRotationRecord
  resume?: ResumeAnswer
  approving: boolean
  rechecking?: true
  due?: true
  checkedAt?: number
}

export interface RotationRun {
  attemptId?: string
  key?: string
  resume?: ResumeAnswer
  approving: boolean
  rechecking: boolean
  due: boolean
  checkedAt?: number
}

export type RotationRunEvent =
  | { type: "recheck" }
  | { type: "step"; on: boolean; failed?: true }
  | {
      type: "answered"
      attemptId: string
      key: string
      resume?: ResumeAnswer
      rechecked: boolean
      at: number
    }

const IDLE: RotationRun = { approving: false, rechecking: false, due: false }

export function rotationRunTransition(
  current: RotationRun | undefined,
  event: RotationRunEvent,
): RotationRun {
  const run = current ?? IDLE
  switch (event.type) {
    case "recheck":
      return { ...run, rechecking: true }
    case "step":
      return { ...run, approving: event.on, due: run.due || event.failed === true }
    case "answered": {
      const rechecking = run.rechecking && !event.rechecked
      const { resume } = event
      if (!resume) return { ...run, rechecking, due: false }
      const read = resume.error === undefined && resume.wait !== "unverifiable"
      const checkedAt = read
        ? event.at
        : run.attemptId === event.attemptId
        ? run.checkedAt
        : undefined
      return {
        attemptId: event.attemptId,
        key: event.key,
        resume,
        approving: run.approving,
        rechecking,
        due: false,
        ...(checkedAt !== undefined && { checkedAt }),
      }
    }
  }
}

export interface RotationRuns {
  readonly view: ReadonlyStore<ReadonlyMap<string, RotationRun>>
  apply(owner: string, event: RotationRunEvent): void
}

export function rotationRuns(): RotationRuns {
  const runs = memoryStore<ReadonlyMap<string, RotationRun>>(new Map())
  return {
    view: runs.readonly,
    apply(owner, event) {
      const key = owner.toLowerCase()
      const next = new Map(runs.get())
      next.set(key, rotationRunTransition(runs.get().get(key), event))
      runs.set(next)
    },
  }
}

export const resumeKey = (record: BackupRotationRecord, ops: OperationIndex) =>
  [
    record.attemptId,
    record.phase,
    record.attention,
    record.suspended,
    record.publish?.count,
    record.recovery?.txHash,
    ...record.fundings.map((funding) => `${funding.localId}:${fundingState(funding, ops)}`),
  ].join("|")

const parked = (record: BackupRotationRecord) =>
  record.attention === "route" || record.attention === "stranded"

export const resumeAnswer = ({ wait, watch, soon }: FlowResult): ResumeAnswer => ({
  wait,
  ...(watch && { watch }),
  ...(soon && { soon }),
})

export const firstPasskeyRequired = (error: unknown) =>
  error instanceof WalletError && error.code === "account.firstPasskeyRequired"

export const resumeDue = (drive: RotationDrive) =>
  !drive.resume || drive.rechecking === true || drive.due === true

export function rotationPolls({ record, resume }: RotationDrive): boolean {
  if (!resume) return false
  return (
    (resume.error !== undefined && !firstPasskeyRequired(resume.error)) ||
    resume.watch === true ||
    (resume.wait !== undefined && !USER_WAITS.has(resume.wait)) ||
    parked(record)
  )
}

export const rotationsDue = (drives: ReadonlyMap<string, RotationDrive>) =>
  [...drives.values()].some((drive) => resumeDue(drive) || rotationPolls(drive))

export const rotationPollMs = (drives: ReadonlyMap<string, RotationDrive>) =>
  [...drives.values()].some((drive) => rotationPolls(drive) && drive.resume?.soon)
    ? RESUME_POLL_SOON_MS
    : RESUME_POLL_MS

export function ownsRotation(record: BackupRotationRecord, address: string | undefined): boolean {
  if (!address) return false
  const own = address.toLowerCase()
  return (
    record.rotation?.builtOver.l2Address.toLowerCase() === own ||
    record.plan?.address.toLowerCase() === own
  )
}

const NONE: readonly BackupRotationRecord[] = []

export function ownedRotations(
  rotations: Pick<BackupRotations, "view">,
  identity: ReadonlyStore<{ value: { address: string } | null }>,
): ReadonlyStore<readonly BackupRotationRecord[]> {
  return derived([rotations.view, identity], ({ records, loaded, failed }, { value }) =>
    loaded && !failed
      ? records.filter(
          (record) => record.phase !== "created" && ownsRotation(record, value?.address),
        )
      : NONE,
  )
}

function driveOf(
  record: BackupRotationRecord,
  run: RotationRun | undefined,
  ops: OperationIndex,
): RotationDrive {
  const attempt = run?.attemptId === record.attemptId
  const current = attempt && run?.key === resumeKey(record, ops)
  return {
    record,
    approving: run?.approving ?? false,
    ...(run?.rechecking && { rechecking: true }),
    ...(run?.due && { due: true }),
    ...(current && run?.resume && { resume: run.resume }),
    ...(attempt && run?.checkedAt !== undefined && { checkedAt: run.checkedAt }),
  }
}

export function rotationDrives(
  owned: ReadonlyStore<readonly BackupRotationRecord[]>,
  runs: ReadonlyStore<ReadonlyMap<string, RotationRun>>,
  ops: ReadonlyStore<OperationIndex>,
): ReadonlyStore<ReadonlyMap<string, RotationDrive>> {
  return derived(
    [owned, runs, ops],
    (records, byOwner, index) =>
      new Map(
        records.map((record) => {
          const owner = record.owner.toLowerCase()
          return [owner, driveOf(record, byOwner.get(owner), index)]
        }),
      ),
  )
}
