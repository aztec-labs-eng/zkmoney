import type { FlowResult, FlowWait } from "../../core/rotation/backupRotationFlow"
import { WalletError } from "../errors"
import type { OperationIndex } from "../operations/operations"
import { derived, memoryStore, type ReadonlyStore } from "../store/store"
import type { BackupRotationRecord, BackupRotations } from "./backupRotations"
import { fundingState } from "./rotationTransition"

/** How long a resume waits before asking the chain again while a step is pending on it. */
export const RESUME_POLL_MS = 15_000
/** The wait while a step's answer is a block or two away, such as a sweep seen but not settled. */
export const RESUME_POLL_SOON_MS = 5_000

/** Waits only a user's tap ends (Fund, Approve, Try again), so none is polled. */
const USER_WAITS: ReadonlySet<FlowWait> = new Set(["funding", "approval", "declined"])

/** What a resume answered. */
export interface ResumeAnswer {
  wait?: FlowWait
  /** The flow still re-reads the sweep: polled whatever the wait. */
  watch?: true
  /** Polled at `RESUME_POLL_SOON_MS`. */
  soon?: true
  error?: unknown
}

/** One owned record with what this page's resumes and the user's steps know of it. */
export interface RotationDrive {
  record: BackupRotationRecord
  /**
   * The last answer for the record as it stands, kept through a poll and the user's recheck until
   * the next one lands. None until a resume answers for the record.
   */
  resume?: ResumeAnswer
  /** A step the user started is running. */
  approving: boolean
  /** The user's recheck is running. */
  rechecking?: true
  /** The user's step failed: the record is resumed again, whatever its answer says. */
  due?: true
  /** The page clock when a resume last read the chain for the record's attempt in full. */
  checkedAt?: number
}

/** What this page's resumes and the user's steps know of one record; never saved. */
export interface RotationRun {
  /** The attempt and resume key the last answer was for. */
  attemptId?: string
  key?: string
  /** The last answer. */
  resume?: ResumeAnswer
  /** Approve or Try again holds the record's turn. */
  approving: boolean
  /** The user's recheck waits for a resume that began after it. */
  rechecking: boolean
  /** A step that failed left the record where its answer may not hold: the next resume answers it. */
  due: boolean
  /** The page clock when a resume last read the chain in full for `attemptId`. */
  checkedAt?: number
}

export type RotationRunEvent =
  | { type: "recheck" }
  | { type: "step"; on: boolean; failed?: true }
  | {
      type: "answered"
      attemptId: string
      key: string
      /** None when the record moved under the resume. */
      resume?: ResumeAnswer
      /** The resume began with the user's recheck waiting, which its answer ends. */
      rechecked: boolean
      at: number
    }

const IDLE: RotationRun = { approving: false, rechecking: false, due: false }

/** The one change of a record's run. */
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
      // `unverifiable` answers when the chain could not be read.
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

/** This page's runs of the session's rotations, by lowercased owner: a memory Store. */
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

/**
 * What a resume reads off the record, its fundings joined to `ops`: a record whose key changed is
 * resumed again, as is one whose funding's Operation moved it to another state.
 */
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

/** A park the chain alone can lift. */
const parked = (record: BackupRotationRecord) =>
  record.attention === "route" || record.attention === "stranded"

/** A flow result as the record's drive shows it. */
export const resumeAnswer = ({ wait, watch, soon }: FlowResult): ResumeAnswer => ({
  wait,
  ...(watch && { watch }),
  ...(soon && { soon }),
})

/**
 * A session on the wrong passkey fails the same way on every resume; signing in with the first
 * passkey opens another session.
 */
export const firstPasskeyRequired = (error: unknown) =>
  error instanceof WalletError && error.code === "account.firstPasskeyRequired"

/**
 * The next resume runs for the record: it has no answer for its key, the user's recheck waits, or
 * the user's step failed.
 */
export const resumeDue = (drive: RotationDrive) =>
  !drive.resume || drive.rechecking === true || drive.due === true

/**
 * The record's answer asks the chain again on the cadence: a step waits on the chain, the flow
 * watches the sweep, a park the chain alone can lift, or a resume failed.
 */
export function rotationPolls({ record, resume }: RotationDrive): boolean {
  if (!resume) return false
  return (
    (resume.error !== undefined && !firstPasskeyRequired(resume.error)) ||
    resume.watch === true ||
    (resume.wait !== undefined && !USER_WAITS.has(resume.wait)) ||
    parked(record)
  )
}

/** Some record wants a resume; none does while each waits on the user's tap. */
export const rotationsDue = (drives: ReadonlyMap<string, RotationDrive>) =>
  [...drives.values()].some((drive) => resumeDue(drive) || rotationPolls(drive))

/** The cadence's wait: short while a polled answer ends within a block or two. */
export const rotationPollMs = (drives: ReadonlyMap<string, RotationDrive>) =>
  [...drives.values()].some((drive) => rotationPolls(drive) && drive.resume?.soon)
    ? RESUME_POLL_SOON_MS
    : RESUME_POLL_MS

/**
 * Whether the record changes the account at `address`: the one-key account its change was built
 * over, or the two-key account the re-root moves the wallet to.
 */
export function ownsRotation(record: BackupRotationRecord, address: string | undefined): boolean {
  if (!address) return false
  const own = address.toLowerCase()
  return (
    record.rotation?.builtOver.l2Address.toLowerCase() === own ||
    record.plan?.address.toLowerCase() === own
  )
}

const NONE: readonly BackupRotationRecord[] = []

/**
 * The saved records past their add that change the identity's account. None while the records load
 * or fail to read: nothing runs over a record the store cannot show.
 */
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

/** The record with its run: an answer shows while it is for the record as it stands. */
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

/** Each owned record's drive, by lowercased owner, its fundings joined to `ops`. */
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

/** A step waiting on the user's tap: a chunk's send, or a retry of a paused or declined move. */
export const awaitsApproval = (drive: RotationDrive) =>
  drive.resume?.wait === "approval" ||
  drive.resume?.wait === "declined" ||
  drive.record.attention === "move"

/** Whether a saved add waits on the user's tap to move on. */
export const approvalWaiting = (drives: ReadonlyMap<string, RotationDrive>) =>
  [...drives.values()].some((drive) => awaitsApproval(drive) && !drive.approving)
