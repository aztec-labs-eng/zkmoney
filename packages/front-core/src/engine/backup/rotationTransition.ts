import type { Address, Hex } from "viem"
import type {
  BackupFunding,
  BackupRotationAttention,
  BackupRotationPhase,
  BackupRotationPlan,
  BackupRotationRecord,
  BackupRotationStored,
  MovePreauth,
  MoveRun,
  MoveSend,
  TokenAmount,
} from "./backupRotations"
import { withOperation, type OperationIndex } from "../operations/operations"
import { moveSendTransition, type MoveSendEvent } from "./moveSends"

/**
 * What became of one funding send. `pending` until its transaction is finalized on L2 or fails;
 * `never-sent` when the send stopped before the node took it; `swept` once its withdrawal reached the
 * deposit address and a sweep took the money; `reverted` once a finalized block holds it reverted, and
 * `dead` once the chain passed its expiry without it.
 */
export type FundingState = "pending" | "never-sent" | "mined" | "swept" | "reverted" | "dead"

/**
 * A funding's state: its saved outcome first, then its withdraw Operation joined from `ops`. An
 * Operation that holds the hash keeps the funding `pending` even once it failed: the settle Task fails
 * it on one dropped receipt, and the transaction can still land until its expiry, so only the flow's
 * read of the chain saves it `reverted` or `dead`. A funding is `never-sent` only with no Operation
 * running or holding a hash, no expiry saved on the entry, and no life of the wallet left behind it:
 * its `session` and expiry go once a send this life started stopped before its hash, or once a
 * resume found no hash on its Operation or its withdrawal row. Anything else may still land.
 */
export function fundingState(
  funding: Pick<BackupFunding, "operationId" | "session" | "expiresAtMs" | "outcome">,
  ops: OperationIndex,
): FundingState {
  if (funding.outcome) return funding.outcome
  const { op } = withOperation(funding, ops)
  if (op && (op.state !== "failed" || op.txHash)) return "pending"
  if (funding.expiresAtMs !== undefined || funding.session !== undefined) return "pending"
  return "never-sent"
}

/** Whether the funding's hash went out: saved on the entry before the node took it, or on its Operation. */
export const fundingSent = (funding: BackupFunding, ops: OperationIndex): boolean =>
  funding.expiresAtMs !== undefined || !!withOperation(funding, ops).op?.txHash

/** Whether a funding's money may reach the deposit address with no sweep to take it: pending, or on L2 and not swept. */
export const fundingLanding = (funding: BackupFunding, ops: OperationIndex): boolean => {
  const state = fundingState(funding, ops)
  return state === "pending" || state === "mined"
}

/** Whether any funding of the attempt may still land at the deposit address. */
export const fundingInFlight = (
  record: Pick<BackupRotationRecord, "fundings">,
  ops: OperationIndex,
): boolean => record.fundings.some((f) => fundingLanding(f, ops))

/** Whether a funding entry was ever appended; the next send mints its own id. */
export const fundingStarted = (record: Pick<BackupRotationRecord, "fundings">): boolean =>
  record.fundings.length > 0

/** Whether the sweep is still re-read from the chain: it has a block to compare and is not yet deep or lost. */
export const sweepWatched = (record: Pick<BackupRotationRecord, "sweep">): boolean =>
  record.sweep?.blockNumber !== undefined &&
  (record.sweep.recheck === undefined || record.sweep.recheck === "gone")

/** Whether a reorg dropped the sweep and it has yet to land again and settle. */
export const sweepGone = (record: Pick<BackupRotationRecord, "sweep">): boolean =>
  record.sweep?.recheck === "gone"

/** Whether the move waits for the user to ask again after they closed a refund's or a chunk's prompt. */
export const moveDeclined = (
  record: Pick<BackupRotationRecord, "phase" | "move" | "refunds">,
): boolean =>
  (record.phase === "rerooted" || record.phase === "moved") &&
  (!!record.move?.runs.at(-1)?.declined || !!record.refunds?.declined)

/** Whether a block holds the send with its effect: checkpointed, or included and not reverted. */
export const moveSendLanded = (send: MoveSend): boolean =>
  !!send.checkpointed || (!!send.inclusion && send.effect !== "reverted")

/**
 * The record as `done` keeps it: the signature, the envelope, its recovery pointer and the moves'
 * pre-authorization gone, the salt too once no funding can land unswept (`landing`, as
 * {@link fundingInFlight} joins it), nothing is held and the sweep is no longer re-read. A record
 * whose funding resolves later is stripped again by the same function.
 */
export function stripSettled(
  settled: BackupRotationRecord,
  landing: boolean,
): BackupRotationRecord {
  const { preauth: _preauth, ...record } = settled
  const { envelopeHex: _envelope, pointer: _pointer, ...backup } = record.backup
  if (!record.rotation) return { ...record, backup }
  const { signature: _signature, sharedSecretSalt, add, ...rest } = record.rotation
  const { envelope: _sealed, ...addRest } = add
  const rotation: BackupRotationStored = { ...rest, add: addRest }
  const held = landing || record.unswept || sweepWatched(record)
  if (held && sharedSecretSalt) {
    rotation.sharedSecretSalt = sharedSecretSalt
  }
  return { ...record, backup, rotation }
}

/**
 * {@link stripSettled} as fields over the record it strips. The pre-authorization is named, so the
 * merge over the stored record drops it too instead of keeping the stored one.
 */
const settled = (
  record: BackupRotationRecord,
  landing: boolean,
): Partial<BackupRotationRecord> => ({
  ...stripSettled(record, landing),
  preauth: undefined,
})

/**
 * `read` over `saved`, token by token: a token read takes its read figure, a zero included, and
 * one whose read failed keeps its saved figure.
 */
export const withReadBalances = (
  saved: readonly TokenAmount[],
  read: readonly TokenAmount[],
): TokenAmount[] => [
  ...saved.filter((b) => !read.some((r) => r.token.toLowerCase() === b.token.toLowerCase())),
  ...read,
]

/** The plan's funding without its prover tip: what the burn carries before a speed is chosen. */
export function untippedFunding(
  plan: Pick<BackupRotationPlan, "fundingAmount" | "proverTip">,
): bigint {
  return BigInt(plan.fundingAmount) - BigInt(plan.proverTip ?? 0)
}

/** The plan funded with `tip` on top of its untipped funding; a zero tip leaves no field behind. */
function tippedPlan(plan: BackupRotationPlan, tip: bigint): BackupRotationPlan {
  const tipped = { ...plan, fundingAmount: (untippedFunding(plan) + tip).toString() }
  if (tip > 0n) tipped.proverTip = tip.toString()
  else delete tipped.proverTip
  return tipped
}

/** The side state, keeping the phase it interrupts so the record can return there. */
const attention = (
  current: BackupRotationRecord,
  reason: NonNullable<BackupRotationRecord["attention"]>,
): Partial<BackupRotationRecord> => ({
  phase: "attention",
  attention: reason,
  suspended: current.phase === "attention" ? current.suspended : current.phase,
})
const CLEARED = { attention: undefined, suspended: undefined } as const
/** Back to `created`, the backup kept: the signed change is dropped for a fresh one. */
const RESTART: Partial<BackupRotationRecord> = {
  phase: "created",
  plan: undefined,
  rotation: undefined,
  fromBlock: undefined,
  publish: undefined,
  ...CLEARED,
}
/** The account's keys changed elsewhere, so the signed change cannot run; nothing of it was funded. */
const CONFLICT: Partial<BackupRotationRecord> = { phase: "conflict", ...CLEARED }

/**
 * Whether the user may still drop the attempt from this state; never while a funding may land
 * (`landing`, as {@link fundingInFlight} joins it).
 */
export function cancellable(record: BackupRotationRecord, landing: boolean): boolean {
  if (landing) return false
  switch (record.phase) {
    case "created":
    case "signed":
    case "published":
    case "conflict":
      return true
    case "attention":
      return (
        (record.attention === "route" || record.attention === "corrupt") &&
        record.suspended !== undefined &&
        cancellable({ ...record, phase: record.suspended, ...CLEARED }, landing)
      )
    default:
      return false
  }
}

/**
 * Whether the user may send the deposit address's money back out: from a stranded record, or a
 * damaged one that cannot be cancelled. A damaged record that can be cancelled is started over.
 * Never while the sweep is gone: that money waits for it to land again. The panel shows its
 * recovery card on the same test, so it never offers what `noteRecovery` would refuse.
 */
export const recoverable = (record: BackupRotationRecord, landing: boolean): boolean =>
  record.phase === "attention" &&
  !sweepGone(record) &&
  (record.attention === "stranded" ||
    (record.attention === "corrupt" && !cancellable(record, landing)))

/**
 * `next` stamped with the time it entered its attention state: kept while the same one goes on,
 * stamped when the record enters one or its reason changes, and dropped once it leaves.
 */
function stampHold(
  current: BackupRotationRecord,
  next: BackupRotationRecord,
  at: number,
): BackupRotationRecord {
  const { heldAt: _heldAt, ...left } = next
  if (next.phase !== "attention") return left
  if (current.phase === "attention" && current.attention === next.attention) return next
  return { ...next, heldAt: at }
}

const SETTLED: readonly BackupRotationPhase[] = ["funded", "swept", "rerooted", "moved", "done"]
const rank = (phase: BackupRotationPhase) => SETTLED.indexOf(phase)
/** A side state ranks below every settled phase, so a settled phase supersedes it. */
const before = (record: BackupRotationRecord, phase: BackupRotationPhase) =>
  rank(record.phase) < rank(phase)

const sameFunding = (a: BackupFunding, b: BackupFunding) =>
  a.attemptId === b.attemptId &&
  a.operationId === b.operationId &&
  a.session === b.session &&
  a.outcome === b.outcome &&
  a.expiresAtMs === b.expiresAtMs

/**
 * Whether the store still reads as the snapshot a step decided over, so the decision applies: the
 * same phase and side state, the same signed change, the same sweep as last read, and the same
 * fundings entry for entry.
 */
const unmoved = (c: BackupRotationRecord, snapshot: BackupRotationRecord) =>
  c.phase === snapshot.phase &&
  c.attention === snapshot.attention &&
  c.suspended === snapshot.suspended &&
  c.rotation?.sipa === snapshot.rotation?.sipa &&
  c.sweep?.blockHash === snapshot.sweep?.blockHash &&
  c.sweep?.recheck === snapshot.sweep?.recheck &&
  c.fundings.length === snapshot.fundings.length &&
  c.fundings.every((f, i) => sameFunding(f, snapshot.fundings[i]!))

/** Whether the move runs still read as the snapshot a cut was taken over. */
const sameRuns = (c: BackupRotationRecord, snapshot: BackupRotationRecord) =>
  JSON.stringify(c.move?.runs ?? []) === JSON.stringify(snapshot.move?.runs ?? [])

/** Whether the refunds still read as the snapshot a step decided over. */
const sameRefunds = (c: BackupRotationRecord, snapshot: BackupRotationRecord) =>
  JSON.stringify(c.refunds ?? null) === JSON.stringify(snapshot.refunds ?? null)

/** Whether the move runs still read as the snapshot, in its phase. */
const sameMove = (c: BackupRotationRecord, snapshot: BackupRotationRecord) =>
  c.phase === snapshot.phase && sameRuns(c, snapshot)

/** Whether the refunds still read as the snapshot, in its phase, with no run planned yet. */
const refundsUnplanned = (c: BackupRotationRecord, snapshot: BackupRotationRecord) =>
  c.phase === snapshot.phase && !c.move?.runs.length && sameRefunds(c, snapshot)

/** Whether the record still holds the signed change the broadcast executor read, by its deposit address. */
const sameChange = (c: BackupRotationRecord, sipa: Address | undefined) =>
  c.rotation?.sipa !== undefined && c.rotation.sipa === sipa

/**
 * Funding `attemptId` while this life's send may still hold it: no chain fact, and its session
 * kept. A resolved entry declines a write over it.
 */
const unresolved = (c: BackupRotationRecord, attemptId: string) =>
  c.fundings.find(
    (f) => f.attemptId === attemptId && f.outcome === undefined && f.session !== undefined,
  )

/** The entry with its `session` and `expiresAtMs` gone: nothing went out under it. */
const unsent = (c: BackupRotationRecord, attemptId: string) =>
  c.fundings.map((f) => {
    if (f.attemptId !== attemptId) return f
    const { session: _session, expiresAtMs: _expiresAtMs, ...rest } = f
    return rest
  })

const withEntry = (c: BackupRotationRecord, attemptId: string, fields: Partial<BackupFunding>) =>
  c.fundings.map((f) => (f.attemptId === attemptId ? { ...f, ...fields } : f))

/** `record` with `events` applied in order; one that does not apply leaves it as it is. */
const withSends = (record: BackupRotationRecord, events: readonly MoveSendEvent[]) =>
  events.reduce((r, event) => moveSendTransition(r, event) ?? r, record)

type SweepKept = NonNullable<BackupRotationRecord["sweep"]>
type Recovery = NonNullable<BackupRotationRecord["recovery"]>
type Reroot = NonNullable<BackupRotationRecord["reroot"]>
/** The record as the step read it: the step applies only while the store still reads so. */
type Basis = { basis: BackupRotationRecord }

/** A move send's event that names the try holding it, by its Operation. */
export type HeldSendEvent = Extract<MoveSendEvent, { type: "sent" | "failed" | "rejected" }>

/** Where a resume's reads leave the record once its fundings, phase and sweep are reconciled. */
export type ResumeOutcome =
  | { type: "swept"; sweep: SweepKept }
  | { type: "installed"; blockHash: Hex; held: boolean }
  | { type: "stranded" }
  | { type: "conflicted" }
  | { type: "restarted" }
  | { type: "corrupt" }

/** What a step found or did, from the reads the flow made of the chain and the other stores. */
export type RotationStep =
  /** The add ended while its record was written. */
  | { type: "abandoned" }
  /** The root key signed the prepared change. */
  | { type: "signed"; plan: BackupRotationPlan; rotation: BackupRotationStored; fromBlock: number }
  /** The change ran on chain and is not settled yet. */
  | ({ type: "appliedPending" } & Basis)
  /** A reason the user must see, with the fundings when a reconciliation read them. */
  | ({ type: "parked"; reason: BackupRotationAttention; fundings?: BackupFunding[] } & Basis)
  /** The account's keys changed elsewhere. */
  | ({ type: "conflicted" } & Basis)
  /** The factory no longer clones the signed change. */
  | ({ type: "restarted" } & Basis)
  /**
   * The change ran without this wallet's funding, read at settled block `blockHash`; `held`
   * while money sits at the deposit address.
   */
  | ({ type: "installed"; blockHash: Hex; held: boolean } & Basis)
  /** The deposit address is written to the rail and its broadcast enqueued. */
  | ({ type: "published" } & Basis)
  /** The deposit address already holds the funding, settled. */
  | ({ type: "depositFunded" } & Basis)
  /** A funding's entry, appended before its send goes out, and the prover tip it carries. */
  | ({ type: "fundingSeeded"; entry: BackupFunding; proverTip: bigint } & Basis)
  /** Funding `funding` got its hash, which expires at `expiresAtMs`, with the moves its approval also authorized. */
  | {
      type: "fundingHashed"
      funding: string
      expiresAtMs: number
      preauth?: Omit<MovePreauth, "funding">
    }
  /** The tracker did not take the funding's hash, so the send is aborted. */
  | { type: "fundingUnstamped"; funding: string }
  /**
   * The funding's send threw. `sent` is the joined answer: its Operation still runs or holds a
   * hash, or its withdrawal row holds one. Only an entry with no hash, saved or joined, was never sent.
   */
  | { type: "fundingUnsent"; funding: string; sent: boolean }
  /** The sweep is settled, with the fundings as the reconciliation read them. */
  | ({ type: "swept"; sweep: SweepKept; fundings: BackupFunding[] } & Basis)
  /** The sweep the record counted is gone before it settled. */
  | ({ type: "sweepLost" } & Basis)
  /** A re-root checkpoint completed; the re-root started at `from`. */
  | { type: "rerootCheckpointed"; from: BackupRotationPhase; reroot: Reroot }
  /** The one-key account's balances, read before the switch. */
  | { type: "oneKeyRead"; from: BackupRotationPhase; balances: TokenAmount[] }
  | { type: "rerooted"; from: BackupRotationPhase; reroot: Reroot }
  /** What the node shows of the latest run's chunks. */
  | ({ type: "chunksRead"; events: MoveSendEvent[] } & Basis)
  /**
   * The run's chunks at `planned`, read with no try in flight and no approval covering them, cut
   * again over the live shape as `recut`; `depositBound` when a cut was planned over deposits.
   */
  | ({
      type: "runRecut"
      planned: number[]
      recut: TokenAmount[]
      depositBound: boolean
    } & Basis)
  /** A fresh run of `chunks`, each riding covered send `cover` when it has one. */
  | ({
      type: "runPlanned"
      chunks: { plan: TokenAmount; cover?: number }[]
      depositBound: boolean
    } & Basis)
  /** Every chunk of the run is included, and not all of them are checkpointed. */
  | { type: "runIncluded" }
  /** A move send's event, only while its sends still read as `basis`. */
  | ({ type: "moveSend"; event: MoveSendEvent } & Basis)
  /** What the try holding a chunk or refund learned; its Operation is the guard. */
  | { type: "heldSend"; event: HeldSendEvent }
  /** The one-key account's open paylinks, listed once before the first run. */
  | ({ type: "refundsListed"; links: string[] } & Basis)
  /** What the node shows of the paylink refunds; `left` while one, read so, has yet to be sent. */
  | ({ type: "refundsRead"; events: MoveSendEvent[]; left: boolean } & Basis)
  /**
   * Nothing is left to move; `held` while money sits at the deposit address, and `landing` while a
   * funding may land there, as {@link fundingInFlight} joins it.
   */
  | ({ type: "finished"; held: boolean; landing: boolean } & Basis)
  /** The user asked again after closing a send's prompt. */
  | { type: "declineCleared" }
  /** The reason for the side state passed. */
  | ({ type: "lifted" } & Basis)
  /** Nothing can land at a finished attempt's deposit address, and nothing is held there. */
  | ({ type: "unstranded"; landing: boolean } & Basis)
  /**
   * A resume's reconciliation: the fundings as read, the phase they take the record to, the sweep
   * when its re-read changed it, then where the reads leave it. `held` while money sits at a
   * finished attempt's deposit address, `landing` while one of the fundings as read may land there.
   */
  | ({
      type: "resumed"
      fundings: BackupFunding[]
      to?: BackupRotationPhase
      sweep?: SweepKept
      outcome?: ResumeOutcome
      held: boolean
      landing: boolean
    } & Basis)
  /** The recovery took the money, and it is settled. */
  | ({ type: "recovered"; recovery: Recovery; landing: boolean } & Basis)
  /** The recovery the attempt waits on, read from the chain. */
  | ({ type: "recoverySeen"; recovery: Recovery } & Basis)
  /** Money may sit at a finished attempt's deposit address. */
  | ({ type: "lateFunding" } & Basis)
  /** The user's L1 transaction that sent the deposit address's money back out. */
  | { type: "recoveryNoted"; txHash: Hex; landing: boolean }
  /** The user left the done screen. */
  | ({ type: "dismissed" } & Basis)
  /** A dismissed record's sweep is no longer re-read. */
  | ({ type: "watchClosed" } & Basis)
  /** The user dropped the attempt, while no funding may land. */
  | ({ type: "cancelled"; landing: boolean } & Basis)
  /** The broadcast for deposit address `sipa` is about to go out. */
  | { type: "publishSent"; sipa: Address | undefined }
  | { type: "publishLanded"; sipa: Address | undefined; l2Block: number }
  /** The chain dropped the broadcast that landed at or past block `since`. */
  | { type: "publishDropped"; sipa: Address | undefined; since: number }

export type RotationEvent =
  /** A new attempt's record. */
  | { type: "created"; record: BackupRotationRecord }
  /** A step of attempt `attemptId`, at time `at`. */
  | (RotationStep & { attemptId: string; at: number })

/**
 * The one place a backup rotation record changes: the next record, `undefined` to leave it as it
 * is, or `null` to remove it.
 * - `created` makes a record only where none is saved. Every other event is for the attempt it
 *   names, so a replaced or removed attempt takes none.
 * - A step decided over `basis`, the record as the step read it, applies only while the store
 *   still reads so: the same phase and side state, signed change, sweep and fundings, or the same
 *   move runs or refunds for a move step.
 * - Cancel, dismiss and an abandoned add remove the record; a dismissed one stays, marked, while its
 *   sweep is re-read.
 * - Each write stamps `updatedAt`, and `heldAt` when the record enters a side state.
 */
export function rotationTransition(
  current: BackupRotationRecord | undefined,
  event: RotationEvent,
): BackupRotationRecord | null | undefined {
  if (event.type === "created") return current ? undefined : event.record
  if (!current || current.attemptId !== event.attemptId) return undefined
  const fields = stepped(current, event)
  if (!fields) return fields
  return stampHold(current, { ...current, ...fields, updatedAt: event.at }, event.at)
}

function stepped(
  c: BackupRotationRecord,
  e: RotationStep & { at: number },
): Partial<BackupRotationRecord> | null | undefined {
  switch (e.type) {
    case "abandoned":
      return c.phase === "created" && !fundingStarted(c) ? null : undefined
    case "signed":
      if (c.phase !== "created") return undefined
      return { phase: "signed", plan: e.plan, rotation: e.rotation, fromBlock: e.fromBlock }
    case "appliedPending":
      return unmoved(c, e.basis) ? {} : undefined
    case "parked":
      if (!unmoved(c, e.basis)) return undefined
      return { ...(e.fundings && { fundings: e.fundings }), ...attention(c, e.reason) }
    case "conflicted":
      return unmoved(c, e.basis) ? CONFLICT : undefined
    case "restarted":
      return unmoved(c, e.basis) ? RESTART : undefined
    case "installed":
      return unmoved(c, e.basis) ? installed(e.blockHash, e.held) : undefined
    case "published":
      if (!unmoved(c, e.basis)) return undefined
      return { phase: "published", publish: c.publish ?? { count: 0, history: [] } }
    case "depositFunded":
      return unmoved(c, e.basis) ? { phase: "funded" } : undefined
    case "fundingSeeded":
      if (!unmoved(c, e.basis)) return undefined
      return {
        ...(c.plan ? { plan: tippedPlan(c.plan, e.proverTip) } : {}),
        fundings: [...c.fundings, e.entry],
      }
    case "fundingHashed":
      if (!unresolved(c, e.funding) || c.phase !== "published") return undefined
      return {
        phase: "funded",
        fundings: withEntry(c, e.funding, { expiresAtMs: e.expiresAtMs }),
        preauth: e.preauth && { ...e.preauth, funding: e.funding },
      }
    case "fundingUnstamped":
      if (!unresolved(c, e.funding)) return undefined
      return {
        ...(c.phase === "funded" ? { phase: "published" } : {}),
        fundings: unsent(c, e.funding),
      }
    case "fundingUnsent": {
      const entry = unresolved(c, e.funding)
      if (!entry || e.sent || entry.expiresAtMs !== undefined) return undefined
      return { fundings: unsent(c, e.funding) }
    }
    case "swept":
      return unmoved(c, e.basis) ? { fundings: e.fundings, ...swept(c, e.sweep) } : undefined
    case "sweepLost":
      return unmoved(c, e.basis) ? { phase: "funded", sweep: undefined, ...CLEARED } : undefined
    case "rerootCheckpointed":
      return c.phase === e.from ? { reroot: { ...c.reroot, ...e.reroot } } : undefined
    case "oneKeyRead": {
      if (c.phase !== e.from) return undefined
      const oneKeyBalances = withReadBalances(c.reroot?.oneKeyBalances ?? [], e.balances)
      return { reroot: { ...c.reroot, oneKeyBalances } }
    }
    case "rerooted":
      if (c.phase !== e.from) return undefined
      return { phase: "rerooted", reroot: { ...c.reroot, ...e.reroot } }
    case "chunksRead":
      return sameMove(c, e.basis) ? { move: withSends(c, e.events).move } : undefined
    case "runRecut":
      return sameMove(c, e.basis) ? recutRun(c, e.planned, e.recut, e.depositBound) : undefined
    case "runPlanned":
      return sameMove(c, e.basis) ? freshRun(c, e.chunks, e.depositBound, e.at) : undefined
    case "runIncluded":
      return c.phase === "rerooted" ? { phase: "moved" } : {}
    case "moveSend": {
      const same = "chunk" in e.event.send ? sameRuns : sameRefunds
      if (!same(c, e.basis)) return undefined
      return moveSendTransition(c, e.event)
    }
    case "heldSend":
      return moveSendTransition(c, e.event)
    case "refundsListed":
      return refundsUnplanned(c, e.basis) ? listedRefunds(c, e.links) : undefined
    case "refundsRead": {
      if (!refundsUnplanned(c, e.basis)) return undefined
      const links = withSends(c, e.events).refunds?.links ?? []
      // A decline holds only over a refund still to send.
      const declined = e.left && c.refunds?.declined
      return { refunds: { links, ...(declined && { declined }) } }
    }
    case "finished": {
      if (!sameRuns(c, e.basis)) return undefined
      const unswept = c.unswept || e.held
      const done = settled(
        { ...c, phase: "done", ...CLEARED, ...(unswept ? { unswept: true } : {}) },
        e.landing,
      )
      const park = !sweepGone(c) && (unswept || e.landing)
      return park ? { ...done, ...attention({ ...c, phase: "done" }, "stranded") } : done
    }
    case "declineCleared": {
      if (!moveDeclined(c)) return undefined
      const runs = c.move?.runs ?? []
      return {
        ...(runs.length > 0 && {
          move: { runs: [...runs.slice(0, -1), { ...runs.at(-1)!, declined: undefined }] },
        }),
        ...(c.refunds && { refunds: { ...c.refunds, declined: undefined } }),
      }
    }
    case "lifted":
      if (!unmoved(c, e.basis) || !c.suspended) return undefined
      // A stranded record goes back without the recovery it was parked with.
      return {
        phase: c.suspended,
        ...CLEARED,
        ...(c.attention === "stranded" && { recovery: undefined }),
      }
    case "unstranded":
      if (!unmoved(c, e.basis) || !c.suspended) return undefined
      return settled({ ...c, phase: c.suspended, ...CLEARED, unswept: undefined }, e.landing)
    case "resumed":
      return unmoved(c, e.basis) ? resumed(c, e) : undefined
    case "recovered":
      if (!unmoved(c, e.basis)) return undefined
      return settled(
        {
          ...c,
          phase: "recovered",
          ...CLEARED,
          unswept: undefined,
          recovery: e.recovery,
          recovered: e.recovery,
        },
        e.landing,
      )
    case "recoverySeen":
      return unmoved(c, e.basis) ? { recovery: e.recovery } : undefined
    case "lateFunding":
      // The earlier recovery goes: kept, it would read as sent for this new money and end the new
      // park on the old transaction.
      return unmoved(c, e.basis) ? { ...attention(c, "stranded"), recovery: undefined } : undefined
    case "recoveryNoted":
      return recoverable(c, e.landing) ? { recovery: { txHash: e.txHash } } : undefined
    case "dismissed":
      if (!unmoved(c, e.basis)) return undefined
      return c.phase === "done" && sweepWatched(c) ? { dismissed: true } : null
    case "watchClosed":
      return unmoved(c, e.basis) && c.dismissed && !c.unswept && !sweepWatched(c) ? null : undefined
    case "cancelled":
      return unmoved(c, e.basis) && cancellable(c, e.landing) ? null : undefined
    case "publishSent": {
      if (!sameChange(c, e.sipa)) return undefined
      const publish = c.publish ?? { count: 0, history: [] }
      return { publish: { ...publish, count: publish.count + 1, lastAt: e.at } }
    }
    case "publishLanded": {
      if (!sameChange(c, e.sipa)) return undefined
      const publish = c.publish ?? { count: 0, history: [] }
      const { l2Block, at } = e
      return { publish: { ...publish, l2Block, history: [...publish.history, { l2Block, at }] } }
    }
    case "publishDropped": {
      if (!sameChange(c, e.sipa) || !c.publish) return undefined
      const history = c.publish.history.filter((landing) => landing.l2Block < e.since)
      return { publish: { ...c.publish, l2Block: history.at(-1)?.l2Block, history } }
    }
  }
}

/** The sweep recorded; which funding it took is judged by the reconciliation, not here. */
function swept(c: BackupRotationRecord, sweep: SweepKept): Partial<BackupRotationRecord> {
  return {
    ...(before(c, "swept") ? { phase: "swept", ...CLEARED } : {}),
    sweep,
    recovery: undefined,
  }
}

/** The change ran without this wallet's funding; money already held at the deposit address stays the user's to recover. */
function installed(blockHash: Hex, held: boolean): Partial<BackupRotationRecord> {
  return {
    phase: "installed",
    installed: { blockHash },
    ...CLEARED,
    ...(held ? { unswept: true } : {}),
    recovery: undefined,
  }
}

function resumed(
  c: BackupRotationRecord,
  e: Extract<RotationStep, { type: "resumed" }>,
): Partial<BackupRotationRecord> {
  const moved: Partial<BackupRotationRecord> = {
    fundings: e.fundings,
    ...(e.to && (c.phase === "attention" ? { suspended: e.to } : { phase: e.to })),
    ...(e.sweep && { sweep: e.sweep }),
  }
  const fields = { ...moved, ...(e.outcome && outcome({ ...c, ...moved }, e.outcome)) }
  const finished = c.phase === "done" || c.phase === "recovered"
  return finished
    ? settled({ ...c, ...fields, ...(e.held ? { unswept: true } : {}) }, e.landing)
    : fields
}

function outcome(c: BackupRotationRecord, read: ResumeOutcome): Partial<BackupRotationRecord> {
  switch (read.type) {
    case "swept":
      return swept(c, read.sweep)
    case "installed":
      return installed(read.blockHash, read.held)
    case "stranded":
    case "corrupt":
      return attention(c, read.type)
    case "conflicted":
      return CONFLICT
    case "restarted":
      return RESTART
  }
}

/**
 * The latest run with its chunks at `planned` cut again as `recut`, after the chunks a block
 * holds and those a cover rides.
 */
function recutRun(
  c: BackupRotationRecord,
  planned: readonly number[],
  recut: readonly TokenAmount[],
  depositBound: boolean,
): Partial<BackupRotationRecord> | undefined {
  const runs = c.move?.runs ?? []
  const run = runs.at(-1)
  if (!run) return undefined
  const kept = run.chunks.filter((ch) => moveSendLanded(ch) || ch.preauth !== undefined)
  const resized: MoveRun = {
    ...run,
    m: kept.length + recut.length,
    depositBound: run.depositBound || depositBound,
    // A decline holds only over a chunk still to send.
    declined: recut.length > 0 ? run.declined : undefined,
  }
  const trimmed = run.chunks
    .flatMap((_, i): MoveSendEvent[] =>
      planned.includes(i) ? [{ type: "trimmed", send: { chunk: i } }] : [],
    )
    .reverse()
  const replanned = recut.map(
    (plan, i): MoveSendEvent => ({ type: "planned", send: { chunk: kept.length + i }, plan }),
  )
  const resizedRecord = { ...c, move: { runs: [...runs.slice(0, -1), resized] } }
  return { move: withSends(resizedRecord, [...trimmed, ...replanned]).move }
}

/** A fresh run of `chunks`, planned at `at`, back at `rerooted`. */
function freshRun(
  c: BackupRotationRecord,
  chunks: readonly { plan: TokenAmount; cover?: number }[],
  depositBound: boolean,
  at: number,
): Partial<BackupRotationRecord> {
  const run: MoveRun = { plannedAt: at, m: chunks.length, depositBound, chunks: [] }
  const planned = chunks.map(
    ({ plan, cover }, i): MoveSendEvent => ({
      type: "planned",
      send: { chunk: i },
      plan,
      ...(cover !== undefined && { cover }),
    }),
  )
  const withRun = { ...c, move: { runs: [...(c.move?.runs ?? []), run] } }
  return { phase: "rerooted", move: withSends(withRun, planned).move }
}

/** The open paylinks as refunds to send, each riding the covered send that names its link. */
function listedRefunds(c: BackupRotationRecord, links: readonly string[]) {
  const sends = c.preauth?.sends ?? []
  const planned = links.map((link, i): MoveSendEvent => {
    const cover = sends.findIndex((send) => send.link === link)
    return { type: "planned", send: { refund: i }, plan: { link }, ...(cover >= 0 && { cover }) }
  })
  return { refunds: withSends({ ...c, refunds: { links: [] } }, planned).refunds }
}
