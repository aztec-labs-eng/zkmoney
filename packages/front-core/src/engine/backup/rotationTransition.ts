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

export type FundingState = "pending" | "never-sent" | "mined" | "swept" | "reverted" | "dead"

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

export const fundingSent = (funding: BackupFunding, ops: OperationIndex): boolean =>
  funding.expiresAtMs !== undefined || !!withOperation(funding, ops).op?.txHash

export const fundingLanding = (funding: BackupFunding, ops: OperationIndex): boolean => {
  const state = fundingState(funding, ops)
  return state === "pending" || state === "mined"
}

export const fundingInFlight = (
  record: Pick<BackupRotationRecord, "fundings">,
  ops: OperationIndex,
): boolean => record.fundings.some((f) => fundingLanding(f, ops))

export const fundingStarted = (record: Pick<BackupRotationRecord, "fundings">): boolean =>
  record.fundings.length > 0

export const sweepWatched = (record: Pick<BackupRotationRecord, "sweep">): boolean =>
  record.sweep?.blockNumber !== undefined &&
  (record.sweep.recheck === undefined || record.sweep.recheck === "gone")

export const sweepGone = (record: Pick<BackupRotationRecord, "sweep">): boolean =>
  record.sweep?.recheck === "gone"

export const moveDeclined = (
  record: Pick<BackupRotationRecord, "phase" | "move" | "refunds">,
): boolean =>
  (record.phase === "rerooted" || record.phase === "moved") &&
  (!!record.move?.runs.at(-1)?.declined || !!record.refunds?.declined)

export const moveSendLanded = (send: MoveSend): boolean =>
  !!send.checkpointed || (!!send.inclusion && send.effect !== "reverted")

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

const settled = (
  record: BackupRotationRecord,
  landing: boolean,
): Partial<BackupRotationRecord> => ({
  ...stripSettled(record, landing),
  preauth: undefined,
})

export const withReadBalances = (
  saved: readonly TokenAmount[],
  read: readonly TokenAmount[],
): TokenAmount[] => [
  ...saved.filter((b) => !read.some((r) => r.token.toLowerCase() === b.token.toLowerCase())),
  ...read,
]

export function untippedFunding(
  plan: Pick<BackupRotationPlan, "fundingAmount" | "proverTip">,
): bigint {
  return BigInt(plan.fundingAmount) - BigInt(plan.proverTip ?? 0)
}

function tippedPlan(plan: BackupRotationPlan, tip: bigint): BackupRotationPlan {
  const tipped = { ...plan, fundingAmount: (untippedFunding(plan) + tip).toString() }
  if (tip > 0n) tipped.proverTip = tip.toString()
  else delete tipped.proverTip
  return tipped
}

const attention = (
  current: BackupRotationRecord,
  reason: NonNullable<BackupRotationRecord["attention"]>,
): Partial<BackupRotationRecord> => ({
  phase: "attention",
  attention: reason,
  suspended: current.phase === "attention" ? current.suspended : current.phase,
})
const CLEARED = { attention: undefined, suspended: undefined } as const
const RESTART: Partial<BackupRotationRecord> = {
  phase: "created",
  plan: undefined,
  rotation: undefined,
  fromBlock: undefined,
  publish: undefined,
  ...CLEARED,
}
const CONFLICT: Partial<BackupRotationRecord> = { phase: "conflict", ...CLEARED }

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

export const recoverable = (record: BackupRotationRecord, landing: boolean): boolean =>
  record.phase === "attention" &&
  !sweepGone(record) &&
  (record.attention === "stranded" ||
    (record.attention === "corrupt" && !cancellable(record, landing)))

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
const before = (record: BackupRotationRecord, phase: BackupRotationPhase) =>
  rank(record.phase) < rank(phase)

const sameFunding = (a: BackupFunding, b: BackupFunding) =>
  a.attemptId === b.attemptId &&
  a.operationId === b.operationId &&
  a.session === b.session &&
  a.outcome === b.outcome &&
  a.expiresAtMs === b.expiresAtMs

const unmoved = (c: BackupRotationRecord, snapshot: BackupRotationRecord) =>
  c.phase === snapshot.phase &&
  c.attention === snapshot.attention &&
  c.suspended === snapshot.suspended &&
  c.rotation?.sipa === snapshot.rotation?.sipa &&
  c.sweep?.blockHash === snapshot.sweep?.blockHash &&
  c.sweep?.recheck === snapshot.sweep?.recheck &&
  c.fundings.length === snapshot.fundings.length &&
  c.fundings.every((f, i) => sameFunding(f, snapshot.fundings[i]!))

const sameRuns = (c: BackupRotationRecord, snapshot: BackupRotationRecord) =>
  JSON.stringify(c.move?.runs ?? []) === JSON.stringify(snapshot.move?.runs ?? [])

const sameRefunds = (c: BackupRotationRecord, snapshot: BackupRotationRecord) =>
  JSON.stringify(c.refunds ?? null) === JSON.stringify(snapshot.refunds ?? null)

const sameMove = (c: BackupRotationRecord, snapshot: BackupRotationRecord) =>
  c.phase === snapshot.phase && sameRuns(c, snapshot)

const refundsUnplanned = (c: BackupRotationRecord, snapshot: BackupRotationRecord) =>
  c.phase === snapshot.phase && !c.move?.runs.length && sameRefunds(c, snapshot)

const sameChange = (c: BackupRotationRecord, sipa: Address | undefined) =>
  c.rotation?.sipa !== undefined && c.rotation.sipa === sipa

const unresolved = (c: BackupRotationRecord, attemptId: string) =>
  c.fundings.find(
    (f) => f.attemptId === attemptId && f.outcome === undefined && f.session !== undefined,
  )

const unsent = (c: BackupRotationRecord, attemptId: string) =>
  c.fundings.map((f) => {
    if (f.attemptId !== attemptId) return f
    const { session: _session, expiresAtMs: _expiresAtMs, ...rest } = f
    return rest
  })

const withEntry = (c: BackupRotationRecord, attemptId: string, fields: Partial<BackupFunding>) =>
  c.fundings.map((f) => (f.attemptId === attemptId ? { ...f, ...fields } : f))

const withSends = (record: BackupRotationRecord, events: readonly MoveSendEvent[]) =>
  events.reduce((r, event) => moveSendTransition(r, event) ?? r, record)

type SweepKept = NonNullable<BackupRotationRecord["sweep"]>
type Recovery = NonNullable<BackupRotationRecord["recovery"]>
type Reroot = NonNullable<BackupRotationRecord["reroot"]>
type Basis = { basis: BackupRotationRecord }

export type HeldSendEvent = Extract<MoveSendEvent, { type: "sent" | "failed" | "rejected" }>

export type ResumeOutcome =
  | { type: "swept"; sweep: SweepKept }
  | { type: "installed"; blockHash: Hex; held: boolean }
  | { type: "stranded" }
  | { type: "conflicted" }
  | { type: "restarted" }
  | { type: "corrupt" }

export type RotationStep =
  | { type: "abandoned" }
  | { type: "signed"; plan: BackupRotationPlan; rotation: BackupRotationStored; fromBlock: number }
  | ({ type: "appliedPending" } & Basis)
  | ({ type: "parked"; reason: BackupRotationAttention; fundings?: BackupFunding[] } & Basis)
  | ({ type: "conflicted" } & Basis)
  | ({ type: "restarted" } & Basis)
  | ({ type: "installed"; blockHash: Hex; held: boolean } & Basis)
  | ({ type: "published" } & Basis)
  | ({ type: "depositFunded" } & Basis)
  | ({ type: "fundingSeeded"; entry: BackupFunding; proverTip: bigint } & Basis)
  | {
      type: "fundingHashed"
      funding: string
      expiresAtMs: number
      preauth?: Omit<MovePreauth, "funding">
    }
  | { type: "fundingUnstamped"; funding: string }
  | { type: "fundingUnsent"; funding: string; sent: boolean }
  | ({ type: "swept"; sweep: SweepKept; fundings: BackupFunding[] } & Basis)
  | ({ type: "sweepLost" } & Basis)
  | { type: "rerootCheckpointed"; from: BackupRotationPhase; reroot: Reroot }
  | { type: "oneKeyRead"; from: BackupRotationPhase; balances: TokenAmount[] }
  | { type: "rerooted"; from: BackupRotationPhase; reroot: Reroot }
  | ({ type: "chunksRead"; events: MoveSendEvent[] } & Basis)
  | ({
      type: "runRecut"
      planned: number[]
      recut: TokenAmount[]
      depositBound: boolean
    } & Basis)
  | ({
      type: "runPlanned"
      chunks: { plan: TokenAmount; cover?: number }[]
      depositBound: boolean
    } & Basis)
  | { type: "runIncluded" }
  | ({ type: "moveSend"; event: MoveSendEvent } & Basis)
  | { type: "heldSend"; event: HeldSendEvent }
  | ({ type: "refundsListed"; links: string[] } & Basis)
  | ({ type: "refundsRead"; events: MoveSendEvent[]; left: boolean } & Basis)
  | ({ type: "finished"; held: boolean; landing: boolean } & Basis)
  | { type: "declineCleared" }
  | ({ type: "lifted" } & Basis)
  | ({ type: "unstranded"; landing: boolean } & Basis)
  | ({
      type: "resumed"
      fundings: BackupFunding[]
      to?: BackupRotationPhase
      sweep?: SweepKept
      outcome?: ResumeOutcome
      held: boolean
      landing: boolean
    } & Basis)
  | ({ type: "recovered"; recovery: Recovery; landing: boolean } & Basis)
  | ({ type: "recoverySeen"; recovery: Recovery } & Basis)
  | ({ type: "lateFunding" } & Basis)
  | { type: "recoveryNoted"; txHash: Hex; landing: boolean }
  | ({ type: "dismissed" } & Basis)
  | ({ type: "watchClosed" } & Basis)
  | ({ type: "cancelled"; landing: boolean } & Basis)
  | { type: "publishSent"; sipa: Address | undefined }
  | { type: "publishLanded"; sipa: Address | undefined; l2Block: number }

export type RotationEvent =
  | { type: "created"; record: BackupRotationRecord }
  | (RotationStep & { attemptId: string; at: number })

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
  }
}

function swept(c: BackupRotationRecord, sweep: SweepKept): Partial<BackupRotationRecord> {
  return {
    ...(before(c, "swept") ? { phase: "swept", ...CLEARED } : {}),
    sweep,
    recovery: undefined,
  }
}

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

function listedRefunds(c: BackupRotationRecord, links: readonly string[]) {
  const sends = c.preauth?.sends ?? []
  const planned = links.map((link, i): MoveSendEvent => {
    const cover = sends.findIndex((send) => send.link === link)
    return { type: "planned", send: { refund: i }, plan: { link }, ...(cover >= 0 && { cover }) }
  })
  return { refunds: withSends({ ...c, refunds: { links: [] } }, planned).refunds }
}
