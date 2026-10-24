import {
  fundingLocalId,
  fundingStarted,
  moveProgress,
  sealMasterKey,
  stripSettled,
  type BackupRotationPasskey,
  type BackupRotationPhase,
  type BackupRotationPlan,
  type BackupRotationRecord,
  type BackupRotationStore,
  type BackupRotationStored,
} from "@obsidion/front-core"
import {
  bytesToBase64Url,
  type CeremonyObserver,
  type PasskeyCeremony,
} from "@obsidion/passkey-web"
import type { Address } from "viem"
import type { BackupAddTracker, BackupCreation } from "../../platform/auth/backupCreation"

/** The account change the root key approves: prepare it, have it signed, and price the sweep. */
export interface RotationSteps {
  prepare(input: {
    owner: Address
    rootPubkeyHex: string
    backup: BackupRotationPasskey
  }): Promise<BackupRotationPlan>
  /** Opens the root passkey's prompt; resolves to the signed change, kept on the record. */
  sign(plan: BackupRotationPlan, signal?: AbortSignal): Promise<BackupRotationStored>
  /** Whether the network pays for the sweep right now, for the change as signed. */
  quote(input: {
    plan: BackupRotationPlan
    rotation: BackupRotationStored
  }): Promise<"ok" | "route">
}

export type SettledPhase = Extract<
  BackupRotationPhase,
  "funded" | "swept" | "rerooted" | "moved" | "done"
>

/** Everything after the Fund screen: send the funding, then report each phase as it settles. */
export interface Settlement {
  fund(record: BackupRotationRecord): Promise<void>
  watch(
    record: BackupRotationRecord,
    onPhase: (phase: SettledPhase, moved?: { included: number; total: number }) => Promise<void>,
    signal?: AbortSignal,
  ): Promise<void>
}

export interface BackupAddDeps {
  /** The L1 account the backup is installed on. */
  owner: Address
  /** A fresh copy of the master key, 32 bytes `Fr` big-endian; zeroed once sealed. */
  masterKey: () => Uint8Array
  rootPubkeyHex: string
  create(
    ceremony: PasskeyCeremony,
    observe: CeremonyObserver,
    signal?: AbortSignal,
  ): Promise<BackupCreation>
  track: BackupAddTracker
  store: BackupRotationStore
  steps: RotationSteps
  settlement: Settlement
  /** An id for this life of the wallet, written on the funding it seeds. */
  session: string
  seal?: typeof sealMasterKey
  now?: () => number
  attemptId?: () => string
}

const toHex = (bytes: Uint8Array) => Buffer.from(bytes).toString("hex")

export type BackupStepCode = "gone" | "pending" | "sent" | "moved" | "no-plan" | "not-cancellable"

/** A step the record's state refuses. The console shows the code, never the message. */
export class BackupStepError extends Error {
  constructor(readonly code: BackupStepCode, message: string) {
    super(`backup add: ${message}`)
    this.name = "BackupStepError"
  }
}

/**
 * The add failed after the passkey was created, so a passkey the account never lists stays on the
 * device. `cause` is what failed.
 */
export class LeftoverPasskeyError extends Error {
  constructor(cause: unknown) {
    super(cause instanceof Error ? cause.message : String(cause), { cause })
    this.name = "LeftoverPasskeyError"
  }
}

/**
 * Create the backup passkey, seal the master key under its PRF and save the attempt. One attempt
 * per account: a record already saved refuses the new one. The tracker's row settles on the saved
 * record: a refusal, a seal error, an abort or a failed write ends the attempt with nothing kept.
 */
export function startBackupAdd(
  deps: BackupAddDeps,
  signal?: AbortSignal,
): Promise<BackupRotationRecord> {
  return deps.track(async (ceremony, observe) => {
    const creation = await deps.create(ceremony, observe, signal)
    try {
      return await saveCreated(deps, creation, signal)
    } catch (err) {
      throw new LeftoverPasskeyError(err)
    }
  })
}

async function saveCreated(
  deps: BackupAddDeps,
  creation: BackupCreation,
  signal?: AbortSignal,
): Promise<BackupRotationRecord> {
  const { created } = creation
  let masterKey: Uint8Array | undefined
  let envelope: Uint8Array
  try {
    masterKey = deps.masterKey()
    envelope = await (deps.seal ?? sealMasterKey)({
      masterKey,
      prfOutput: creation.prfOutput,
      slot: creation.slot,
      account: deps.owner,
      credentialId: created.credentialId,
    })
  } finally {
    creation.prfOutput.fill(0)
    masterKey?.fill(0)
  }
  const at = deps.now?.() ?? Date.now()
  const record: BackupRotationRecord = {
    owner: deps.owner,
    attemptId: deps.attemptId?.() ?? crypto.randomUUID(),
    phase: "created",
    backup: {
      credentialId: created.credentialId,
      pubkeyHex: toHex(created.pubkey),
      envelopeHex: toHex(envelope),
      userHandle: bytesToBase64Url(created.userHandle),
      prfSlot: creation.slot,
      prfAaguid: created.aaguid,
      securityKey: creation.securityKey,
      transports: created.transports,
    },
    fundings: [],
    createdAt: at,
    updatedAt: at,
  }
  // The abort is read in the same step as the insert, so an add ended while the store was being
  // read saves nothing.
  const stored = await deps.store.update(deps.owner, (current) => {
    signal?.throwIfAborted()
    return current ? null : record
  })
  if (stored !== record) throw new BackupStepError("pending", "an attempt is already pending")
  // An add ended while its record was being written drops that record, as long as it is still
  // this attempt and nothing was sent for it.
  if (signal?.aborted) {
    await deps.store.removeIf(
      deps.owner,
      (c) => c.attemptId === record.attemptId && c.phase === "created" && !fundingStarted(c),
    )
    signal.throwIfAborted()
  }
  return record
}

type Patch =
  | Partial<BackupRotationRecord>
  | ((current: BackupRotationRecord) => Partial<BackupRotationRecord>)

/**
 * Patch the attempt over what the store holds, in one read-modify-write. A cancelled or replaced
 * attempt throws. A stored record that `allow` refuses stays as it is, with `applied` false, so a
 * step that finishes after the record moved past it writes nothing back.
 */
async function save(
  deps: BackupAddDeps,
  record: BackupRotationRecord,
  patch: Patch,
  allow: (current: BackupRotationRecord) => boolean = () => true,
): Promise<{ record: BackupRotationRecord; applied: boolean }> {
  let applied = false
  const stored = await deps.store.update(record.owner, (current) => {
    if (!current || current.attemptId !== record.attemptId || !allow(current)) return null
    applied = true
    const fields = typeof patch === "function" ? patch(current) : patch
    return { ...current, ...fields, updatedAt: deps.now?.() ?? Date.now() }
  })
  if (stored?.attemptId !== record.attemptId) throw new BackupStepError("gone", "attempt is gone")
  return { record: stored, applied }
}

/** Prepare the change and have the root key approve it: `created` → `signed`. */
export async function approveBackupAdd(
  deps: BackupAddDeps,
  record: BackupRotationRecord,
  signal?: AbortSignal,
): Promise<BackupRotationRecord> {
  const plan = await deps.steps.prepare({
    owner: deps.owner,
    rootPubkeyHex: deps.rootPubkeyHex,
    backup: record.backup,
  })
  const rotation = await deps.steps.sign(plan, signal)
  return (
    await save(deps, record, { phase: "signed", plan, rotation }, (c) => c.phase === "created")
  ).record
}

/** A record the quote may still move: approved, nothing sent, or parked on the route. */
const quotable = (c: BackupRotationRecord) =>
  !fundingStarted(c) &&
  (c.phase === "signed" || (c.phase === "attention" && c.attention === "route"))

/**
 * Whether the network pays for the sweep. Not paying parks the attempt as `attention: route`;
 * paying again returns it to `signed`. A quote that answers once the funding is stamped changes
 * nothing.
 */
export async function checkBackupRoute(
  deps: BackupAddDeps,
  record: BackupRotationRecord,
): Promise<BackupRotationRecord> {
  if (!record.plan || !record.rotation)
    throw new BackupStepError("no-plan", "nothing approved to quote")
  if (fundingStarted(record)) return record
  const quote = await deps.steps.quote({ plan: record.plan, rotation: record.rotation })
  if (quote === "ok") {
    return record.phase === "attention"
      ? (
          await save(
            deps,
            record,
            { phase: "signed", attention: undefined, suspended: undefined },
            quotable,
          )
        ).record
      : record
  }
  return record.attention === "route"
    ? record
    : (
        await save(
          deps,
          record,
          (c) => ({ phase: "attention", attention: "route", suspended: c.phase }),
          quotable,
        )
      ).record
}

/**
 * Send the funding: `signed` → `published`. The record is stamped before the send, and only the
 * stamp that lands sends, so from the first moment funds may have moved the attempt cannot be
 * cancelled or funded again, even if the send or the later save fails.
 */
export async function fundBackupAdd(
  deps: BackupAddDeps,
  record: BackupRotationRecord,
): Promise<BackupRotationRecord> {
  if (fundingStarted(record)) throw new BackupStepError("sent", "funding already sent")
  const stamp = await save(
    deps,
    record,
    (c) => ({
      fundings: [
        {
          attemptId: c.attemptId,
          localId: fundingLocalId(c.attemptId),
          sentAt: deps.now?.() ?? Date.now(),
          session: deps.session,
          outcome: "pending",
        },
      ],
    }),
    (c) => c.phase === "signed" && !fundingStarted(c),
  )
  if (!stamp.applied) throw new BackupStepError("sent", "funding already sent")
  await deps.settlement.fund(stamp.record)
  // The watch may have moved the record on while the send was out; a later phase stands.
  return (await save(deps, stamp.record, { phase: "published" }, (c) => c.phase === "signed"))
    .record
}

const fundedPath: BackupRotationPhase[] = [
  "signed",
  "published",
  "funded",
  "swept",
  "rerooted",
  "moved",
  "done",
  "installed",
]

/** Where a phase sits on the funded path; a side state sits before all of them, so a settled phase supersedes it. */
const rank = (phase: BackupRotationPhase) => fundedPath.indexOf(phase)

/** One forwarding run with `included` of `total` chunks landed, as the settlement reports it. */
export const moveRun = (
  moved: { included: number; total: number },
  at: number,
): NonNullable<BackupRotationRecord["move"]> => ({
  runs: [
    {
      plannedAt: at,
      m: moved.total,
      depositBound: false,
      chunks: Array.from({ length: moved.total }, (_, i) => ({
        token: "dai",
        amount: "0",
        state: i < moved.included ? "included" : "planned",
      })),
    },
  ],
})

/**
 * Follow the funding through to `done`, saving each phase it reaches. A phase the record is already
 * past is not written back; the envelope and the signature leave the record at `done`.
 */
export async function watchBackupAdd(
  deps: BackupAddDeps,
  record: BackupRotationRecord,
  signal?: AbortSignal,
): Promise<BackupRotationRecord> {
  let current = record
  await deps.settlement.watch(
    record,
    async (phase, moved) => {
      const forward = (c: BackupRotationRecord) =>
        rank(phase) > rank(c.phase) ||
        (phase === "moved" &&
          c.phase === "moved" &&
          (moved?.included ?? 0) > (moveProgress(c)?.included ?? 0))
      const patch = (c: BackupRotationRecord): Partial<BackupRotationRecord> =>
        phase === "done"
          ? { ...stripSettled(c), phase }
          : { phase, ...(moved ? { move: moveRun(moved, deps.now?.() ?? Date.now()) } : {}) }
      current = (await save(deps, current, patch, forward)).record
    },
    signal,
  )
  return current
}

/** Whether the user may still drop the attempt: nothing sent, or stopped before anything was. */
export function cancellable(record: BackupRotationRecord): boolean {
  if (fundingStarted(record)) return false
  if (record.phase === "attention")
    return record.attention === "route" || record.attention === "corrupt"
  return record.phase === "created" || record.phase === "signed" || record.phase === "conflict"
}

/**
 * Drop the attempt. The stored record decides, read as it is removed, so a cancel over a stale
 * snapshot never deletes a record whose funding was stamped meanwhile.
 */
export async function cancelBackupAdd(
  deps: Pick<BackupAddDeps, "store">,
  record: BackupRotationRecord,
): Promise<void> {
  if (!cancellable(record))
    throw new BackupStepError("not-cancellable", `${record.phase} cannot be cancelled`)
  const removed = await deps.store.removeIf(
    record.owner,
    (current) => current.attemptId === record.attemptId && cancellable(current),
  )
  if (removed) return
  const current = await deps.store.get(record.owner)
  if (!current) return
  if (current.attemptId === record.attemptId)
    throw new BackupStepError("sent", "funding already sent")
  throw new BackupStepError("moved", "the attempt moved on")
}

/** Phases the panel keeps following after a reload; a stamped `signed` record may have sent already. */
export function inFlight(record: BackupRotationRecord): boolean {
  switch (record.phase) {
    case "signed":
      return fundingStarted(record)
    case "published":
    case "funded":
    case "swept":
    case "rerooted":
    case "moved":
      return true
    default:
      return false
  }
}
