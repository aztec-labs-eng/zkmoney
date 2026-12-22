import { TxExecutionResult, TxStatus } from "@aztec-labs/stdlib/tx"
import { L1_SWEEP_RECHECK_DEPTH } from "@obsidion/core/constants"
import {
  BackupSetConflictError,
  VerificationUnavailableError,
  type PersistedRotation,
  type PersistedRotationVerdict,
  type RotationFundability,
  type SpendShape,
  type TxHashCallback,
  TxRejectedError,
} from "@obsidion/sdk"
import { nextOperationId } from "@obsidion/sdk"
import type { Address, Hex } from "viem"
import { WalletError } from "../../engine/errors"
import {
  operationIndex,
  withOperation,
  type OperationIndex,
  type Operations,
} from "../../engine/operations/operations"
import { loadRecords } from "../../engine/store/persistentStore"
import { INCLUDED_TIERS, type ReorgTxReceiptLike } from "../services/chain/receiptTypes"
import {
  fundingLocalId,
  persistedRotation,
  storeRotation,
  type BackupFunding,
  type BackupPublish,
  type BackupRotationPhase,
  type BackupRotationPlan,
  type BackupRotationRecord,
  type BackupRotations,
  type LinkRefundRecord,
  type MovePreauth,
  type MoveSend,
  type TokenAmount,
} from "../../engine/backup/backupRotations"
import { bestEffort, toFailure, type Failure } from "../../engine/errors"
import {
  moveSendState,
  moveSendTransition,
  type MoveSendAt,
  type MoveSendEvent,
} from "../../engine/backup/moveSends"
import {
  cancellable,
  fundingInFlight,
  fundingLanding,
  fundingSent,
  fundingStarted,
  fundingState,
  moveDeclined,
  moveSendLanded,
  recoverable,
  sweepGone,
  sweepWatched,
  type HeldSendEvent,
  type ResumeOutcome,
  type RotationEvent,
  type RotationStep,
} from "../../engine/backup/rotationTransition"
import { planMove, spentShape, type MoveDeposits } from "./planMove"

export const PUBLISH_INTERVAL_MS = 24 * 60 * 60 * 1000
export const PUBLISH_BOUND = 12

export type TxOutcome =
  | {
      kind: "included"
      blockNumber: number
      blockHash: string
      effect: "success" | "reverted"
      checkpointed: boolean
    }
  | { kind: "mined" }
  | { kind: "reverted" }
  | { kind: "pending" }
  | { kind: "dead" }
  | { kind: "unknown" }

export interface OutcomeNode {
  getTxReceipt(txHash: string): Promise<ReorgTxReceiptLike>
  finalizedTimestampMs(): Promise<number>
}

export async function txOutcome(
  node: Pick<OutcomeNode, "getTxReceipt" | "finalizedTimestampMs">,
  txHash: string,
  expiresAtMs: number | undefined,
  nowMs: number,
): Promise<TxOutcome> {
  try {
    const seen = held(await node.getTxReceipt(txHash))
    if (seen) return seen
    if (expiresAtMs === undefined || nowMs <= expiresAtMs) return { kind: "pending" }
    if ((await node.finalizedTimestampMs()) <= expiresAtMs) return { kind: "pending" }
    return held(await node.getTxReceipt(txHash)) ?? { kind: "dead" }
  } catch {
    return { kind: "unknown" }
  }
}

function held(receipt: ReorgTxReceiptLike): TxOutcome | undefined {
  const reverted = receipt.executionResult === TxExecutionResult.REVERTED
  if (receipt.status === TxStatus.FINALIZED) return { kind: reverted ? "reverted" : "mined" }
  if (INCLUDED_TIERS.has(receipt.status)) {
    return {
      kind: "included",
      blockNumber: receipt.blockNumber ?? 0,
      blockHash: receipt.blockHash ?? "",
      effect: reverted ? "reverted" : "success",
      checkpointed: receipt.status !== TxStatus.PROPOSED,
    }
  }
  return receipt.status === TxStatus.PENDING ? { kind: "pending" } : undefined
}

export interface FundingRow {
  phase: string
  l2TxHash?: string
  withdrawalId?: string
  startTime: number
  recipient: string
}

export interface SweepSeen {
  index: string
  blockNumber: number
  blockHash: Hex
  credited: bigint
}

export interface SettledBlock {
  number: number
  hash: Hex
}

export interface RotationL1 {
  settledBlock(): Promise<SettledBlock>
  isSettled(block: { blockNumber: number; blockHash: Hex }): Promise<boolean>
  txBlock(txHash: Hex): Promise<{ blockNumber: number; blockHash: Hex } | undefined>
  sipaBalance(sipa: Address, at?: "latest" | SettledBlock): Promise<bigint>
  sweep(sipa: Address, fromBlock: number): Promise<SweepSeen | undefined>
  recovery(sipa: Address, fromBlock: number): Promise<Hex | undefined>
  releaseSettled(withdrawalId: string, at: SettledBlock): Promise<boolean>
}

export interface SendAuth {
  nonce: Hex
  intents: Hex[]
  witness?: Hex
}

export interface MoveAttempt {
  operationId: string
  prompt: boolean
  claim(): Promise<void>
  onTxHash: TxHashCallback
  signal?: AbortSignal
  auth?: SendAuth
}

export interface MoveDeps {
  tokens(): Promise<string[]>
  shape(token: string): Promise<SpendShape>
  deposits(token: string, shape: SpendShape): Promise<MoveDeposits>
  cap(token: string): Promise<bigint>
  usesLeft(): Promise<boolean>
  send(chunk: TokenAmount, attempt: MoveAttempt): Promise<void>
  links(): Promise<string[]>
  refundable(link: string): Promise<"now" | "later" | "spending" | "spent">
  refund(link: string, attempt: MoveAttempt): Promise<void>
  declined(err: unknown): boolean
}

export interface RotationFlowDeps {
  store: BackupRotations
  now(): number
  mintAttemptId(): string
  activeSince: number
  session: string
  operations: Pick<Operations, "view">
  verify(rotation: PersistedRotation): Promise<PersistedRotationVerdict>
  fundability(rotation: PersistedRotation): Promise<RotationFundability>
  route(rotation: PersistedRotation): Promise<"ok" | "route">
  l1: RotationL1
  node: OutcomeNode
  tracker: {
    row(localId: string): Promise<FundingRow | undefined>
    stamp(localId: string, txHash: string): Promise<void>
  }
  sign(rotation: Omit<PersistedRotation, "signature">): Promise<Hex>
  publish(record: BackupRotationRecord, rotation: PersistedRotation): Promise<void>
  republish(record: BackupRotationRecord): Promise<void>
  fund(record: BackupRotationRecord, funding: BackupFunding, onTxHash: FundingTxHash): Promise<void>
  reroot(
    record: BackupRotationRecord,
    checkpoint: (fields: RerootCheckpoints) => Promise<void>,
  ): Promise<RerootCheckpoints>
  move: MoveDeps
}

export type RerootCheckpoints = NonNullable<BackupRotationRecord["reroot"]>

export type FundingTxHash = (
  txHash: string,
  meta: Parameters<TxHashCallback>[1],
  preauth?: Omit<MovePreauth, "funding">,
) => Promise<void>

export type FlowWait =
  | "unverifiable"
  | "applied-pending"
  | "funding"
  | "sweep"
  | "burn"
  | "chunk"
  | "uses"
  | "recovery"
  | "declined"
  | "approval"
  | "link"

export interface FlowResult {
  record: BackupRotationRecord
  wait?: FlowWait
  watch?: true
  soon?: true
}

export interface RunOptions {
  prompt?: boolean
  signal?: AbortSignal
}

export const recordMoved = (error: unknown): boolean =>
  error instanceof WalletError &&
  (error.code === "backupPasskey.recordMoved" || error.code === "backupPasskey.attemptGone")

const fundingUnsaved = (cause: unknown) =>
  new WalletError("backupPasskey.fundingUnsaved", "the funding's hash was not saved", { cause })

const rotationEvent = (
  deps: Pick<RotationFlowDeps, "now">,
  record: BackupRotationRecord,
  step: RotationStep,
): RotationEvent => ({ ...step, attemptId: record.attemptId, at: deps.now() })

async function save(
  deps: Pick<RotationFlowDeps, "store" | "now">,
  record: BackupRotationRecord,
  step: RotationStep,
): Promise<BackupRotationRecord> {
  const { held, applied } = await deps.store.apply(record.owner, rotationEvent(deps, record, step))
  if (held?.attemptId !== record.attemptId)
    throw new WalletError("backupPasskey.attemptGone", "attempt is gone")
  if (!applied) throw new WalletError("backupPasskey.recordMoved", "the record moved on")
  return held
}

const whole = (record: BackupRotationRecord): PersistedRotation | undefined =>
  record.rotation?.signature && record.rotation.sharedSecretSalt && record.rotation.add.envelope
    ? persistedRotation(record.rotation)
    : undefined

const acting = (record: BackupRotationRecord): BackupRotationPhase =>
  record.phase === "attention" && record.attention === "route" && record.suspended
    ? record.suspended
    : record.phase

const sweepKept = (sweep: SweepSeen): NonNullable<BackupRotationRecord["sweep"]> => ({
  index: sweep.index,
  blockNumber: sweep.blockNumber,
  blockHash: sweep.blockHash,
  credited: sweep.credited.toString(),
})

const AFTER_SWEEP: readonly BackupRotationPhase[] = ["swept", "rerooted", "moved", "done"]

async function recheckSweep(
  deps: RotationFlowDeps,
  record: BackupRotationRecord,
  sipa: Address,
  fromBlock: number,
): Promise<NonNullable<BackupRotationRecord["sweep"]> | undefined> {
  const saved = record.sweep!
  const seen = await deps.l1.sweep(sipa, fromBlock)
  const settledNumber = async () => (await deps.l1.settledBlock()).number
  if (!seen || !(await deps.l1.isSettled(seen))) {
    const lost = (await settledNumber()) - saved.blockNumber! >= L1_SWEEP_RECHECK_DEPTH
    const recheck = lost ? "lost" : "gone"
    return saved.recheck === recheck ? undefined : { ...saved, recheck }
  }
  const deep = (await settledNumber()) - seen.blockNumber >= L1_SWEEP_RECHECK_DEPTH
  const next = { ...sweepKept(seen), ...(deep ? { recheck: "deep" as const } : {}) }
  return sameSweep(next, saved) ? undefined : next
}

const sameSweep = (
  a: NonNullable<BackupRotationRecord["sweep"]>,
  b: NonNullable<BackupRotationRecord["sweep"]>,
) =>
  a.index === b.index &&
  a.blockNumber === b.blockNumber &&
  a.blockHash === b.blockHash &&
  a.credited === b.credited &&
  a.recheck === b.recheck

async function readFundability(
  deps: RotationFlowDeps,
  rotation: PersistedRotation,
): Promise<RotationFundability | "conflict"> {
  try {
    return await deps.fundability(rotation)
  } catch (err) {
    if (err instanceof BackupSetConflictError) return "conflict"
    throw err
  }
}

async function readInstalled(
  deps: RotationFlowDeps,
  rotation: PersistedRotation,
): Promise<{ blockHash: Hex; held: boolean }> {
  const block = await deps.l1.settledBlock()
  return { blockHash: block.hash, held: await depositHeld(deps, rotation.sipa) }
}

export interface SignInput {
  prepared: Omit<PersistedRotation, "signature">
  plan: BackupRotationPlan
  fromBlock: number
}

export async function signRotation(
  deps: RotationFlowDeps,
  record: BackupRotationRecord,
  input: SignInput,
): Promise<BackupRotationRecord> {
  if (record.phase !== "created")
    throw new WalletError("backupPasskey.recordMoved", "already signed")
  const signature = await deps.sign(input.prepared)
  return save(deps, record, {
    type: "signed",
    plan: input.plan,
    rotation: storeRotation({ ...input.prepared, signature }),
    fromBlock: input.fromBlock,
  })
}

async function preconditions(
  deps: RotationFlowDeps,
  record: BackupRotationRecord,
  rotation: PersistedRotation,
): Promise<{ step: RotationStep; wait?: FlowWait } | undefined> {
  const basis = record
  const verdict = await readFundability(deps, rotation)
  switch (verdict) {
    case "fundable":
      return (await deps.route(rotation)) === "ok"
        ? undefined
        : { step: { type: "parked", reason: "route", basis } }
    case "conflict":
      return { step: { type: "conflicted", basis } }
    case "applied":
      return { step: { type: "installed", basis, ...(await readInstalled(deps, rotation)) } }
    case "applied-pending":
      return { step: { type: "appliedPending", basis }, wait: "applied-pending" }
    case "superseded": {
      const held = (await readDeposit(deps, rotation.sipa, fundingFloor(record.plan))).held
      return {
        step: held ? { type: "parked", reason: "stranded", basis } : { type: "restarted", basis },
      }
    }
    default: {
      const unknown: never = verdict
      throw new WalletError("invariant", `backup rotation: unknown fundability ${String(unknown)}`)
    }
  }
}

export async function publishRotation(
  deps: RotationFlowDeps,
  record: BackupRotationRecord,
): Promise<FlowResult> {
  const rotation = whole(record)
  if (!rotation || record.phase !== "signed")
    throw new WalletError("backupPasskey.recordMoved", "not signed")
  const stop = await preconditions(deps, record, rotation)
  if (stop) return { record: await save(deps, record, stop.step), wait: stop.wait }
  await deps.publish(record, rotation)
  return { record: await save(deps, record, { type: "published", basis: record }) }
}

export async function fundRotation(
  deps: RotationFlowDeps,
  record: BackupRotationRecord,
  proverTip = 0n,
): Promise<FlowResult> {
  const rotation = whole(record)
  if (!rotation || record.phase !== "published")
    throw new WalletError("backupPasskey.recordMoved", "not published")
  if (fundingInFlight(record, await operationsNow(deps)))
    throw new WalletError("backupPasskey.fundingOpen", "a funding may still land")
  const stop = await preconditions(deps, record, rotation)
  if (stop) return { record: await save(deps, record, stop.step), wait: stop.wait }
  if (await depositFunded(deps, record)) {
    return { record: await save(deps, record, { type: "depositFunded", basis: record }) }
  }
  const attemptId = fundingStarted(record) ? deps.mintAttemptId() : record.attemptId
  const entry: BackupFunding = {
    attemptId,
    localId: fundingLocalId(attemptId),
    operationId: nextOperationId("withdraw"),
    session: deps.session,
  }
  const seeded = await save(deps, record, {
    type: "fundingSeeded",
    basis: record,
    entry,
    proverTip,
  })
  const onTxHash: FundingTxHash = async (txHash, { expiresAtMs }, preauth) => {
    try {
      await save(deps, seeded, { type: "fundingHashed", funding: attemptId, expiresAtMs, preauth })
    } catch (err) {
      throw fundingUnsaved(err)
    }
    try {
      await deps.tracker.stamp(entry.localId, txHash)
    } catch (err) {
      await bestEffort(
        "backupPasskey.recordUnsaved",
        save(deps, seeded, { type: "fundingUnstamped", funding: attemptId }),
      )
      throw fundingUnsaved(err)
    }
  }
  try {
    await deps.fund(seeded, entry, onTxHash)
  } catch (err) {
    await bestEffort(
      "backupPasskey.recordUnsaved",
      (async () => {
        const { op } = withOperation(entry, await operationsNow(deps))
        const sent =
          (!!op && (op.state !== "failed" || !!op.txHash)) ||
          !!(await deps.tracker.row(entry.localId))?.l2TxHash
        await save(deps, seeded, { type: "fundingUnsent", funding: attemptId, sent })
      })(),
    )
    throw err
  }
  const after = await deps.store.get(record.owner)
  if (after?.attemptId !== record.attemptId)
    throw new WalletError("backupPasskey.attemptGone", "attempt is gone")
  return { record: after }
}

export async function watchRotation(
  deps: RotationFlowDeps,
  record: BackupRotationRecord,
): Promise<FlowResult> {
  const watching =
    record.phase === "funded" ||
    record.phase === "swept" ||
    (record.phase === "attention" &&
      record.attention === "stranded" &&
      record.suspended !== "done" &&
      record.suspended !== "recovered")
  const sipa = record.rotation?.sipa
  if (!watching || !sipa || record.fromBlock === undefined)
    throw new WalletError("backupPasskey.recordMoved", "nothing to watch")
  const sweep = await deps.l1.sweep(sipa, record.fromBlock)
  if (sweep) {
    if (!(await deps.l1.isSettled(sweep))) return { record, wait: "sweep", soon: true }
    const { fundings, corrupt } = await reconcileFundings(deps, record, await operationsNow(deps))
    const step: RotationStep = corrupt
      ? { type: "parked", reason: "corrupt", basis: record, fundings }
      : { type: "swept", basis: record, fundings, sweep: sweepKept(sweep) }
    return { record: await save(deps, record, step) }
  }
  if (record.sweep) {
    return { record: await save(deps, record, { type: "sweepLost", basis: record }) }
  }
  const rotation = whole(record)
  const stranded = record.phase === "attention" && record.attention === "stranded"
  if (rotation && !stranded && (await deps.route(rotation)) !== "ok") {
    return { record: await save(deps, record, { type: "parked", reason: "route", basis: record }) }
  }
  const count = record.publish?.count ?? 0
  if (count >= PUBLISH_BOUND && (await readDeposit(deps, sipa)).settled) {
    return {
      record: await save(deps, record, { type: "parked", reason: "stranded", basis: record }),
    }
  }
  if (
    record.phase === "funded" &&
    count < PUBLISH_BOUND &&
    publishLanded(record, 0) &&
    publishDue(record.publish, deps.now()).due
  )
    await deps.republish(record)
  return { record, wait: "sweep" }
}

export async function rerootRotation(
  deps: RotationFlowDeps,
  record: BackupRotationRecord,
): Promise<BackupRotationRecord> {
  if (record.phase !== "swept" && record.phase !== "installed") {
    throw new WalletError("backupPasskey.recordMoved", "not swept")
  }
  const from = record.phase
  const checkpoint = async (fields: RerootCheckpoints) => {
    await save(deps, record, { type: "rerootCheckpointed", from, reroot: fields })
  }
  if (!record.reroot?.switched) {
    const read = await readOneKeyBalances(deps.move)
    if (read.length > 0) await save(deps, record, { type: "oneKeyRead", from, balances: read })
  }
  const reroot = await deps.reroot(record, checkpoint)
  return save(deps, record, { type: "rerooted", from, reroot })
}

export async function readOneKeyBalances(
  move: Pick<MoveDeps, "tokens" | "shape">,
): Promise<TokenAmount[]> {
  const tokens = (await bestEffort("balance.unread", move.tokens())) ?? []
  const read = await Promise.all(
    tokens.map((token) =>
      bestEffort(
        "balance.unread",
        move.shape(token).then(({ balance }) => ({ token, amount: `${balance}` })),
      ),
    ),
  )
  return read.filter((balance) => balance !== undefined)
}

const operationsNow = async (deps: Pick<RotationFlowDeps, "operations">) =>
  operationIndex(await loadRecords(deps.operations.view))

const sendOpen = (send: MoveSend, ops: OperationIndex) => {
  const state = moveSendState(send, ops)
  return (
    state === "claimed" ||
    state === "submitted" ||
    (state === "included" && send.effect === "reverted")
  )
}

async function sendRead(
  deps: RotationFlowDeps,
  send: MoveSend,
  at: MoveSendAt,
  ops: OperationIndex,
): Promise<MoveSendEvent | undefined> {
  const { operationId } = send
  if (!operationId || send.checkpointed) return undefined
  const read = { send: at, operationId }
  const state = moveSendState(send, ops)
  const txHash = withOperation(send, ops).op?.txHash
  if ((state !== "submitted" && state !== "included") || !txHash) return undefined
  const outcome = await txOutcome(deps.node, txHash, send.expiresAtMs, deps.now())
  switch (outcome.kind) {
    case "included":
      return {
        ...read,
        type: "included",
        inclusion: { blockNumber: outcome.blockNumber, blockHash: outcome.blockHash },
        reverted: outcome.effect === "reverted",
        checkpointed: outcome.checkpointed,
      }
    case "mined":
      return { ...read, type: "mined" }
    case "reverted":
    case "dead":
      return { ...read, type: "dropped" }
    case "pending":
      return { ...read, type: "pending" }
    default:
      return undefined
  }
}

async function readSends(
  deps: RotationFlowDeps,
  record: BackupRotationRecord,
  sends: "chunks" | "refunds",
  ops: OperationIndex,
): Promise<MoveSendEvent[]> {
  const list =
    sends === "chunks" ? record.move?.runs.at(-1)?.chunks ?? [] : record.refunds?.links ?? []
  const events = await Promise.all(
    list.map((send, i) =>
      sendRead(deps, send, sends === "chunks" ? { chunk: i } : { refund: i }, ops),
    ),
  )
  return events.filter((event) => event !== undefined)
}

type Covered = MoveSend & { preauth?: number }

const coveredSends = (record: BackupRotationRecord): Covered[] => [
  ...(record.refunds?.links ?? []),
  ...(record.move?.runs ?? []).flatMap((run) => run.chunks),
]

async function batchWritten(
  deps: RotationFlowDeps,
  record: BackupRotationRecord,
  preauth: MovePreauth,
  batch: number,
): Promise<boolean> {
  if (
    coveredSends(record).some(
      (s) =>
        s.preauth !== undefined && preauth.sends[s.preauth]?.batch === batch && moveSendLanded(s),
    )
  )
    return true
  const funding = batch === 0 && record.fundings.find((f) => f.attemptId === preauth.funding)
  if (!funding) return false
  const ops = await operationsNow(deps)
  const state = fundingState(funding, ops)
  if (state === "mined" || state === "swept") return true
  const txHash = withOperation(funding, ops).op?.txHash
  if (state !== "pending" || !txHash) return false
  const outcome = await txOutcome(deps.node, txHash, funding.expiresAtMs, deps.now())
  return outcome.kind === "mined" || (outcome.kind === "included" && outcome.effect === "success")
}

async function sendAuth(
  deps: RotationFlowDeps,
  record: BackupRotationRecord,
  index: number | undefined,
): Promise<SendAuth | undefined> {
  const preauth = record.preauth
  const send = index === undefined ? undefined : preauth?.sends[index]
  const batch = send && preauth?.batches[send.batch]
  if (!preauth || !send || !batch) return undefined
  return {
    nonce: send.nonce,
    intents: batch.intents,
    ...(!(await batchWritten(deps, record, preauth, send.batch)) && { witness: batch.witness }),
  }
}

function nodeRefusal(err: unknown): TxRejectedError | undefined {
  for (let e = err; e instanceof Error; e = e.cause) if (e instanceof TxRejectedError) return e
  return undefined
}

const envelopeRefused = (err: unknown) => toFailure(err).code === "backupPasskey.envelopeRefused"

async function refusedForGood(refusal: TxRejectedError | undefined): Promise<boolean> {
  if (!refusal || refusal.retryable) return false
  await bestEffort(
    "backupPasskey.sendRefused",
    Promise.reject(
      new WalletError("backupPasskey.sendRefused", refusal.reasons.join(", "), { cause: refusal }),
    ),
  )
  return true
}

function spentCover(auth: SendAuth | undefined, err: unknown): Failure | undefined {
  const failure = auth && toFailure(err)
  return failure?.code === "backupPasskey.coverSpent" ? failure : undefined
}

function unusedTransfers(record: BackupRotationRecord, token: string) {
  const used = new Set(coveredSends(record).map((s) => s.preauth))
  return (record.preauth?.sends ?? []).flatMap((send, index) =>
    send.token === token && send.amount !== undefined && !send.failure && !used.has(index)
      ? [{ index, amount: BigInt(send.amount) }]
      : [],
  )
}

async function freshChunks(deps: RotationFlowDeps, record: BackupRotationRecord, token: string) {
  let shape = await deps.move.shape(token)
  const chunks: { plan: TokenAmount; cover?: number }[] = []
  for (const { index, amount } of unusedTransfers(record, token)) {
    if (amount > shape.balance) break
    chunks.push({ plan: { token, amount: amount.toString() }, cover: index })
    shape = spentShape(shape, amount)
  }
  if (shape.balance === 0n) return { chunks, upper: false }
  const plan = planMove(shape, await deps.move.cap(token), await deps.move.deposits(token, shape))
  return {
    chunks: [
      ...chunks,
      ...plan.chunks.map((c) => ({ plan: { token, amount: c.amount.toString() } })),
    ],
    upper: plan.bound === "upper",
  }
}

async function cut(deps: RotationFlowDeps, token: string, owed: bigint) {
  const shape = await deps.move.shape(token)
  const deposits = await deps.move.deposits(token, shape)
  const balance = owed < shape.balance ? owed : shape.balance
  return planMove({ ...shape, balance }, await deps.move.cap(token), deposits)
}

export async function moveRotation(
  deps: RotationFlowDeps,
  record: BackupRotationRecord,
  { prompt = true, signal }: RunOptions = {},
): Promise<FlowResult> {
  if (record.phase !== "rerooted" && record.phase !== "moved") {
    throw new WalletError("backupPasskey.recordMoved", "not rerooted")
  }
  let run = record.move?.runs.at(-1)
  let current = record
  if (!run) {
    const links = await takeBackLinks(deps, current, { prompt, signal })
    if ("stop" in links) return links.stop
    current = links.settled
  }
  if (run) {
    const ops = await operationsNow(deps)
    const events = await readSends(deps, current, "chunks", ops)
    current = await save(deps, current, { type: "chunksRead", basis: current, events })
    run = current.move!.runs.at(-1)!
    const chunks = run.chunks
    if (chunks.some((c) => sendOpen(c, ops))) return { record: current, wait: "chunk" }
    const planned = chunks.flatMap((c, i) =>
      moveSendState(c, ops) === "planned" && c.preauth === undefined ? [i] : [],
    )
    if (planned.length > 0) {
      const owing = planned.map((i) => chunks[i]!)
      const recut: TokenAmount[] = []
      let depositBound = false
      for (const token of new Set(owing.map((c) => c.token))) {
        const owed = owing
          .filter((c) => c.token === token)
          .reduce((t, c) => t + BigInt(c.amount), 0n)
        const fresh = await cut(deps, token, owed)
        depositBound ||= fresh.bound === "upper"
        recut.push(...fresh.chunks.map((c) => ({ token, amount: c.amount.toString() })))
      }
      current = await save(deps, current, {
        type: "runRecut",
        basis: current,
        planned,
        recut,
        depositBound,
      })
      run = current.move!.runs.at(-1)!
    }
  }
  if (!run || run.chunks.every(moveSendLanded)) {
    if (run && !run.chunks.every((c) => c.checkpointed)) {
      return { record: await save(deps, current, { type: "runIncluded" }), wait: "chunk" }
    }
    const fresh: { plan: TokenAmount; cover?: number }[] = []
    let depositBound = false
    for (const token of await deps.move.tokens()) {
      const { chunks, upper } = await freshChunks(deps, current, token)
      depositBound ||= upper
      fresh.push(...chunks)
    }
    if (fresh.length === 0) return { record: await finishRotation(deps, current) }
    current = await save(deps, current, {
      type: "runPlanned",
      basis: current,
      chunks: fresh,
      depositBound,
    })
  }
  return sendNextChunk(deps, current, { prompt, signal })
}

async function sendNextChunk(
  deps: RotationFlowDeps,
  record: BackupRotationRecord,
  { prompt, signal }: RunOptions,
): Promise<FlowResult> {
  const runs = record.move!.runs
  const run = runs.at(-1)!
  const ops = await operationsNow(deps)
  const at = run.chunks.findIndex((c) => moveSendState(c, ops) === "planned")
  if (at < 0) return { record, wait: "chunk" }
  const chunk = run.chunks[at]!
  const auth = await sendAuth(deps, record, chunk.preauth)
  if (run.declined && !auth) return { record, wait: "declined" }
  if (!(await deps.move.usesLeft())) return { record, wait: "uses" }
  if (!auth && (!prompt || signal?.aborted)) return { record, wait: "approval" }
  const send = { chunk: at }
  const operationId = nextOperationId("send")
  const attempt = moveAttempt(deps, record, send, chunk, operationId, { prompt, signal }, auth)
  let withdrawn = false
  try {
    await deps.move.send(chunk, attempt)
  } catch (err) {
    if (!attempt.claimed) throw err
    withdrawn = !auth && !!signal?.aborted && err === signal.reason
    const declined = !auth && !withdrawn && deps.move.declined(err)
    const refusal = attempt.sent ? nodeRefusal(err) : undefined
    const apply = attempt.apply
    const spent = spentCover(auth, err)
    const envelope = envelopeRefused(err)
    await bestEffort(
      "backupPasskey.recordUnsaved",
      apply({
        type: "failed",
        send,
        operationId,
        ...(spent && { refused: spent }),
        ...(auth && envelope && !spent && { recut: true as const }),
        ...(declined && { declined: true as const }),
      }),
    )
    if (refusal) {
      await bestEffort(
        "backupPasskey.recordUnsaved",
        apply({ type: "rejected", send, operationId, ...(spent && { refused: spent }) }),
      )
    }
    if (envelope || (await refusedForGood(refusal))) {
      return {
        record: await save(deps, record, { type: "parked", reason: "move", basis: record }),
      }
    }
    if (!declined && !withdrawn && !spent && !refusal) throw err
  }
  await readSentChunk(deps, record, at)
  const after = await deps.store.get(record.owner)
  if (after?.attemptId !== record.attemptId)
    throw new WalletError("backupPasskey.attemptGone", "attempt is gone")
  return {
    record: after,
    wait: withdrawn ? "approval" : moveDeclined(after) ? "declined" : "chunk",
  }
}

async function readSentChunk(deps: RotationFlowDeps, record: BackupRotationRecord, at: number) {
  const stored = await deps.store.get(record.owner)
  const sent = stored?.move?.runs.at(-1)?.chunks[at]
  if (!stored || !sent) return
  const ops = await operationsNow(deps)
  if (moveSendState(sent, ops) !== "submitted") return
  const event = await sendRead(deps, sent, { chunk: at }, ops)
  const seen = event && moveSendTransition(stored, event)?.move?.runs.at(-1)?.chunks[at]
  if (!seen || !moveSendLanded(seen)) return
  await bestEffort(
    "backupPasskey.recordUnsaved",
    save(deps, stored, { type: "chunksRead", basis: stored, events: [event] }),
  )
}

async function takeBackLinks(
  deps: RotationFlowDeps,
  record: BackupRotationRecord,
  options: RunOptions,
): Promise<{ settled: BackupRotationRecord } | { stop: FlowResult }> {
  let current = record
  if (!current.refunds) {
    const links = await deps.move.links()
    current = await save(deps, current, { type: "refundsListed", basis: current, links })
  }
  const ops = await operationsNow(deps)
  const events = await readSends(deps, current, "refunds", ops)
  const read = events.reduce((r, event) => moveSendTransition(r, event) ?? r, current)
  const planned = (l: LinkRefundRecord) => moveSendState(l, ops) === "planned"
  const left = (read.refunds?.links ?? []).some(planned)
  current = await save(deps, current, { type: "refundsRead", basis: current, events, left })
  const links = current.refunds!.links
  if (links.every((l) => l.checkpointed || l.skipped)) return { settled: current }
  if (links.some((l) => sendOpen(l, ops))) return { stop: { record: current, wait: "chunk" } }
  if (left) return { stop: await sendNextRefund(deps, current, options) }
  return { stop: { record: current, wait: "chunk" } }
}

async function sendNextRefund(
  deps: RotationFlowDeps,
  record: BackupRotationRecord,
  { prompt, signal }: RunOptions,
): Promise<FlowResult> {
  const ops = await operationsNow(deps)
  const planned = (l: LinkRefundRecord) => moveSendState(l, ops) === "planned"
  const next = record.refunds!.links.find(planned)
  if (record.refunds!.declined && !(await sendAuth(deps, record, next?.preauth)))
    return { record, wait: "declined" }
  let current = record
  const skip = (snapshot: BackupRotationRecord, at: number) =>
    save(deps, snapshot, {
      type: "moveSend",
      basis: snapshot,
      event: {
        type: "skipped",
        send: { refund: at },
        read: snapshot.refunds!.links[at]!.operationId,
      },
    })
  let at: number
  for (;;) {
    at = current.refunds!.links.findIndex(planned)
    if (at < 0) return { record: current, wait: "chunk" }
    const refundable = await deps.move.refundable(current.refunds!.links[at]!.link)
    if (refundable === "later") return { record: current, wait: "link" }
    if (refundable === "spending") return { record: current, wait: "chunk" }
    if (refundable === "now") break
    current = await skip(current, at)
  }
  const refund = current.refunds!.links[at]!
  const { link, preauth } = refund
  const auth = await sendAuth(deps, current, preauth)
  if (!(await deps.move.usesLeft())) return { record: current, wait: "uses" }
  if (!auth && (!prompt || signal?.aborted)) return { record: current, wait: "approval" }
  const send = { refund: at }
  const operationId = nextOperationId("paylink-refund")
  const attempt = moveAttempt(deps, current, send, refund, operationId, { prompt, signal }, auth)
  let withdrawn = false
  let later = false
  try {
    await deps.move.refund(link, attempt)
  } catch (err) {
    if (!attempt.claimed) throw err
    withdrawn = !auth && !!signal?.aborted && err === signal.reason
    const declined = !auth && !withdrawn && deps.move.declined(err)
    const refusal = attempt.sent ? nodeRefusal(err) : undefined
    const apply = attempt.apply
    const refundable =
      withdrawn || declined
        ? "now"
        : (await bestEffort("paylink.statusUnread", deps.move.refundable(link))) ?? "now"
    later = refundable === "later"
    const spent = spentCover(auth, err)
    const skipped = refundable === "spent" && { skipped: true as const }
    await bestEffort(
      "backupPasskey.recordUnsaved",
      apply({
        type: "failed",
        send,
        operationId,
        ...skipped,
        ...(spent && { refused: spent }),
        ...(declined && { declined: true as const }),
      }),
    )
    if (refusal) {
      await bestEffort(
        "backupPasskey.recordUnsaved",
        apply({
          type: "rejected",
          send,
          operationId,
          ...skipped,
          ...(spent && { refused: spent }),
        }),
      )
    }
    if (envelopeRefused(err) || (await refusedForGood(refusal))) {
      return {
        record: await save(deps, current, { type: "parked", reason: "move", basis: current }),
      }
    }
    if (!declined && !withdrawn && !spent && !refusal && refundable === "now") throw err
  }
  const after = await deps.store.get(record.owner)
  if (after?.attemptId !== record.attemptId)
    throw new WalletError("backupPasskey.attemptGone", "attempt is gone")
  return {
    record: after,
    wait: withdrawn ? "approval" : moveDeclined(after) ? "declined" : later ? "link" : "chunk",
  }
}

function moveAttempt(
  deps: RotationFlowDeps,
  record: BackupRotationRecord,
  send: MoveSendAt,
  read: MoveSend,
  operationId: string,
  { prompt, signal }: RunOptions,
  auth: SendAuth | undefined,
) {
  const apply = (event: HeldSendEvent) => save(deps, record, { type: "heldSend", event })
  const attempt = {
    operationId,
    prompt: !!prompt,
    ...(auth ? { auth } : { signal }),
    apply,
    claimed: false,
    sent: false,
    async claim() {
      await save(deps, record, {
        type: "moveSend",
        basis: record,
        event: { type: "claimed", send, operationId, read: read.operationId },
      })
      attempt.claimed = true
    },
    async onTxHash(_txHash: string, { expiresAtMs }: { expiresAtMs: number }) {
      await apply({ type: "sent", send, operationId, expiresAtMs })
      attempt.sent = true
    },
  }
  return attempt
}

export async function finishRotation(
  deps: RotationFlowDeps,
  record: BackupRotationRecord,
): Promise<BackupRotationRecord> {
  const sipa = record.rotation?.sipa
  const held = !!sipa && !sweepGone(record) && (await depositHeld(deps, sipa))
  const landing = fundingInFlight(record, await operationsNow(deps))
  return save(deps, record, { type: "finished", basis: record, held, landing })
}

export async function retryMove(
  deps: RotationFlowDeps,
  record: BackupRotationRecord,
  { signal }: RunOptions = {},
): Promise<FlowResult> {
  if (moveDeclined(record)) {
    return resumeRotation(deps, await save(deps, record, { type: "declineCleared" }), {
      prompt: true,
      signal,
    })
  }
  if (record.attention !== "move" || !record.suspended)
    throw new WalletError("backupPasskey.recordMoved", "not a paused move")
  return resumeRotation(deps, await save(deps, record, { type: "lifted", basis: record }), {
    prompt: true,
    signal,
  })
}

export async function fundingEvidence(
  deps: Pick<RotationFlowDeps, "tracker" | "l1" | "operations">,
  record: BackupRotationRecord,
): Promise<boolean> {
  const ops = await operationsNow(deps)
  if (record.fundings.some((f) => f.outcome !== undefined || fundingSent(f, ops))) return true
  for (const funding of record.fundings) {
    const row = await deps.tracker.row(funding.localId)
    if (row?.l2TxHash) return true
  }
  return depositSeen(deps, record)
}

interface Deposit {
  held: boolean
  settled: boolean
}

async function readDeposit(
  deps: Pick<RotationFlowDeps, "l1">,
  sipa: Address,
  floor = 1n,
  at?: SettledBlock,
): Promise<Deposit> {
  const latest = await deps.l1.sipaBalance(sipa, "latest")
  const settled = await deps.l1.sipaBalance(sipa, at)
  return { held: latest >= floor || settled >= floor, settled: settled >= floor }
}

async function depositHeld(deps: Pick<RotationFlowDeps, "l1">, sipa: Address): Promise<boolean> {
  return (await readDeposit(deps, sipa)).held
}

function fundingFloor(plan: BackupRotationPlan | undefined): bigint {
  const floor = plan?.deposited ? BigInt(plan.deposited) : 0n
  return floor > 0n ? floor : 1n
}

async function depositFunded(
  deps: Pick<RotationFlowDeps, "l1">,
  record: BackupRotationRecord,
): Promise<boolean> {
  const sipa = record.rotation?.sipa
  if (!sipa) return false
  return (await readDeposit(deps, sipa, fundingFloor(record.plan))).settled
}

async function depositSeen(
  deps: Pick<RotationFlowDeps, "l1">,
  record: BackupRotationRecord,
  floor = 1n,
): Promise<boolean> {
  const sipa = record.rotation?.sipa
  if (!sipa) return false
  if ((await readDeposit(deps, sipa, floor)).held) return true
  return (await deps.l1.sweep(sipa, record.fromBlock ?? 0)) !== undefined
}

async function reconcileFundings(
  deps: RotationFlowDeps,
  record: BackupRotationRecord,
  ops: OperationIndex,
): Promise<{
  fundings: BackupFunding[]
  corrupt: boolean
  stuck: boolean
  burn: boolean
  landed: boolean
}> {
  const sipa = record.rotation?.sipa
  let corrupt = false
  let stuck = false
  let burn = false
  const released = new Set<string>()
  const hashed = new Set<string>()
  let settledAt: Promise<SettledBlock> | undefined
  const settled = () => (settledAt ??= deps.l1.settledBlock())
  const judged = await Promise.all(
    record.fundings.map(async (funding): Promise<BackupFunding> => {
      if (!fundingLanding(funding, ops)) return funding
      const row = await deps.tracker.row(funding.localId)
      const { op } = withOperation(funding, ops)
      const misfiled =
        row !== undefined &&
        ((sipa !== undefined && row.recipient.toLowerCase() !== sipa.toLowerCase()) ||
          (row.l2TxHash !== undefined &&
            op?.txHash !== undefined &&
            row.l2TxHash.toLowerCase() !== op.txHash.toLowerCase()))
      if (misfiled) corrupt = true
      const judge = async (f: BackupFunding, onL2: boolean) => {
        if (misfiled && f.outcome === "mined") stuck = true
        const releasing = onL2 && !misfiled && row?.phase === "done" && row.withdrawalId
        if (releasing && (await deps.l1.releaseSettled(row.withdrawalId!, await settled()))) {
          released.add(f.attemptId)
        }
        return f
      }
      if (funding.outcome === "mined") {
        hashed.add(funding.attemptId)
        return judge(funding, true)
      }
      const txHash = op?.txHash ?? row?.l2TxHash
      if (txHash) {
        hashed.add(funding.attemptId)
        const outcome = await txOutcome(deps.node, txHash, funding.expiresAtMs, deps.now())
        const final =
          outcome.kind === "mined" || outcome.kind === "reverted" || outcome.kind === "dead"
            ? outcome.kind
            : undefined
        const onL2 =
          final === "mined" || (outcome.kind === "included" && outcome.effect === "success")
        return judge(final ? { ...funding, outcome: final } : funding, onL2)
      }
      const seededHere = funding.session === deps.session
      const burning = row?.phase === "submitting" && row.startTime >= deps.activeSince
      if (seededHere || burning || op?.state === "local") {
        burn = true
        return funding
      }
      const { session: _session, expiresAtMs: _expiresAtMs, ...unsent } = funding
      return unsent
    }),
  )
  const landed = judged.some(
    (f) => (hashed.has(f.attemptId) || fundingSent(f, ops)) && fundingLanding(f, ops),
  )
  if (released.size === 0 || !sipa) return { fundings: judged, corrupt, stuck, burn, landed }
  const at = await settled()
  if (
    (await readDeposit(deps, sipa, 1n, at)).settled ||
    !(await deps.l1.isSettled({ blockNumber: at.number, blockHash: at.hash }))
  ) {
    return { fundings: judged, corrupt, stuck, burn, landed }
  }
  const fundings = judged.map((f) =>
    released.has(f.attemptId) ? { ...f, outcome: "swept" as const } : f,
  )
  return { fundings, corrupt, stuck, burn, landed }
}

export async function resumeRotation(
  deps: RotationFlowDeps,
  record: BackupRotationRecord,
  { prompt = false, signal }: RunOptions = {},
): Promise<FlowResult> {
  let current = record
  for (let reads = 1; ; reads++) {
    const result = await resumeOnce(deps, current, { prompt, signal })
    if (result !== MOVED) return result
    const fresh = await deps.store.get(record.owner)
    if (fresh?.attemptId !== record.attemptId)
      throw new WalletError("backupPasskey.attemptGone", "attempt is gone")
    if (reads >= RESUME_READS) return { record: fresh }
    current = fresh
  }
}

const RESUME_READS = 3
const MOVED = Symbol("moved")

async function resumeOnce(
  deps: RotationFlowDeps,
  record: BackupRotationRecord,
  options: RunOptions,
): Promise<FlowResult | typeof MOVED> {
  let current = record
  const rotation = current.attention === "corrupt" ? undefined : whole(current)
  if (rotation) {
    let verdict: PersistedRotationVerdict
    try {
      verdict = await deps.verify(rotation)
    } catch (err) {
      if (err instanceof VerificationUnavailableError)
        return { record: current, wait: "unverifiable" }
      throw err
    }
    if (verdict.verdict === "corrupt") {
      return {
        record: await save(deps, current, { type: "parked", reason: "corrupt", basis: current }),
      }
    }
  }
  if (current.rotation && current.fromBlock !== undefined && current.phase !== "created") {
    const snapshot = current
    const sipa = current.rotation.sipa
    const fromBlock = current.fromBlock
    const ops = await operationsNow(deps)
    const { fundings, corrupt, stuck, burn, landed } = await reconcileFundings(deps, snapshot, ops)
    let wait: FlowWait | undefined
    let soon: true | undefined
    let sweep = snapshot.sweep
    let watched = false
    let to: BackupRotationPhase | undefined
    let rechecked: NonNullable<BackupRotationRecord["sweep"]> | undefined
    let outcome: ResumeOutcome | undefined
    if (corrupt) {
      outcome = { type: "corrupt" }
    } else {
      const phase = acting(snapshot)
      const awaitingFunds = phase === "published" || phase === "funded"
      const beforeSweep = awaitingFunds || phase === "signed"
      const funded = beforeSweep && !landed && !burn && (await depositFunded(deps, snapshot))
      to =
        phase === "funded" && !landed && !burn && !funded
          ? "published"
          : phase === "published" && (landed || funded)
          ? "funded"
          : undefined
      const after = to ?? phase
      const under = snapshot.phase === "attention" ? snapshot.suspended : snapshot.phase
      const rechecking = !!under && AFTER_SWEEP.includes(under) && sweepWatched(snapshot)
      rechecked = rechecking
        ? await bestEffort(
            "backupPasskey.depositUnread",
            recheckSweep(deps, snapshot, sipa, fromBlock),
          )
        : undefined
      sweep = rechecked ?? sweep
      watched = rechecking && sweepWatched({ sweep })
      if (burn && after === "published") {
        wait = "burn"
      } else if (rotation && beforeSweep) {
        const seen = await deps.l1.sweep(sipa, fromBlock)
        const published = after === "published"
        if (seen) {
          if (await deps.l1.isSettled(seen)) outcome = { type: "swept", sweep: sweepKept(seen) }
          else if (published) {
            wait = "sweep"
            soon = true
          }
        } else {
          const verdict = await readFundability(deps, rotation)
          if (verdict === "applied") {
            outcome = { type: "installed", ...(await readInstalled(deps, rotation)) }
          } else if (verdict === "applied-pending" && published) {
            wait = "applied-pending"
          } else if (verdict === "superseded" || verdict === "conflict") {
            const held = (await readDeposit(deps, sipa, fundingFloor(snapshot.plan))).held
            outcome =
              after === "funded" || held
                ? { type: "stranded" }
                : verdict === "conflict"
                ? { type: "conflicted" }
                : { type: "restarted" }
          }
        }
      }
    }
    const finished = snapshot.phase === "done" || snapshot.phase === "recovered"
    const held = finished && !sweepGone({ sweep }) && (await depositHeld(deps, sipa))
    try {
      current = await save(deps, snapshot, {
        type: "resumed",
        basis: snapshot,
        fundings,
        to,
        sweep: rechecked,
        outcome,
        held,
        landing: fundingInFlight({ fundings }, ops),
      })
    } catch (err) {
      if (err instanceof WalletError && err.code === "backupPasskey.recordMoved") return MOVED
      throw err
    }
    const watching = (result: FlowResult): FlowResult =>
      watched ? { ...result, watch: true } : result
    if (wait) return watching({ record: current, wait, ...(soon && { soon }) })
    if (stuck) return watching({ record: current })
    return watching(await step(deps, current, options))
  }
  return step(deps, current, options)
}

async function step(
  deps: RotationFlowDeps,
  current: BackupRotationRecord,
  options: RunOptions,
): Promise<FlowResult> {
  switch (current.phase) {
    case "signed":
      return publishRotation(deps, current)
    case "published":
      return { record: current, wait: "funding" }
    case "funded":
      return watchRotation(deps, current)
    case "swept":
    case "installed":
      return { record: await rerootRotation(deps, current) }
    case "rerooted":
    case "moved":
      return moveRotation(deps, current, options)
    case "attention":
      return resumeAttention(deps, current, options)
    case "done":
    case "recovered": {
      const late = await lateFunding(deps, current)
      if (late.record.phase === "done" && late.record.dismissed && !sweepWatched(late.record)) {
        await deps.store.apply(
          current.owner,
          rotationEvent(deps, current, { type: "watchClosed", basis: late.record }),
        )
      }
      return late
    }
    default:
      return { record: current }
  }
}

async function resumeAttention(
  deps: RotationFlowDeps,
  record: BackupRotationRecord,
  options: RunOptions,
): Promise<FlowResult> {
  const suspended = record.suspended
  if (!suspended) return { record }
  const finished = suspended === "done" || suspended === "recovered"
  switch (record.attention) {
    case "route": {
      const rotation = whole(record)
      if (!rotation || (await deps.route(rotation)) !== "ok") return { record }
      return resumeRotation(
        deps,
        await save(deps, record, { type: "lifted", basis: record }),
        options,
      )
    }
    case "stranded": {
      if (finished) return strandedStanding(deps, record)
      if (await nothingLanding(deps, record)) {
        const recovery = await currentRecovery(deps, record)
        if (recovery) {
          if (!(await recoverySettled(deps, recovery))) {
            return awaitRecovery(deps, record, recovery, true)
          }
          const rotation = whole(record)
          const live = rotation ? await readFundability(deps, rotation) : undefined
          if (live !== "applied" && live !== "applied-pending") {
            const landing = fundingInFlight(record, await operationsNow(deps))
            return {
              record: await save(deps, record, {
                type: "recovered",
                basis: record,
                recovery,
                landing,
              }),
            }
          }
        }
        return resumeRotation(
          deps,
          await save(deps, record, { type: "lifted", basis: record }),
          options,
        )
      }
      const watched = await watchRotation(deps, record)
      const rotation = whole(watched.record)
      if (
        watched.record.phase !== "attention" ||
        watched.record.attention !== "stranded" ||
        !rotation ||
        (await readFundability(deps, rotation)) !== "applied"
      ) {
        return watched
      }
      const installed = await save(deps, watched.record, {
        type: "installed",
        basis: watched.record,
        ...(await readInstalled(deps, rotation)),
      })
      return { record: await rerootRotation(deps, installed) }
    }
    case "corrupt": {
      if (finished) return { record }
      const recovery = await currentRecovery(deps, record)
      if (!recovery) return { record }
      const emptied = await nothingLanding(deps, record)
      if (!emptied || !(await recoverySettled(deps, recovery))) {
        return awaitRecovery(deps, record, recovery, emptied)
      }
      const landing = fundingInFlight(record, await operationsNow(deps))
      return {
        record: await save(deps, record, { type: "recovered", basis: record, recovery, landing }),
      }
    }
    default:
      return { record }
  }
}

async function recoverySeen(
  deps: RotationFlowDeps,
  record: BackupRotationRecord,
): Promise<BackupRotationRecord["recovery"]> {
  const sipa = record.rotation?.sipa
  if (!sipa || record.fromBlock === undefined) return undefined
  const txHash = await deps.l1.recovery(sipa, record.fromBlock)
  return txHash && { txHash }
}

async function currentRecovery(
  deps: RotationFlowDeps,
  record: BackupRotationRecord,
): Promise<BackupRotationRecord["recovery"]> {
  const saved = record.recovery
  if (!saved) return recoverySeen(deps, record)
  if (await deps.l1.txBlock(saved.txHash)) return saved
  return (await recoverySeen(deps, record)) ?? saved
}

async function recoverySettled(
  deps: RotationFlowDeps,
  recovery: NonNullable<BackupRotationRecord["recovery"]>,
): Promise<boolean> {
  const block = await deps.l1.txBlock(recovery.txHash)
  return !!block && (await deps.l1.isSettled(block))
}

async function awaitRecovery(
  deps: RotationFlowDeps,
  record: BackupRotationRecord,
  recovery: NonNullable<BackupRotationRecord["recovery"]>,
  emptied: boolean,
): Promise<FlowResult> {
  const saved = record.recovery
  const kept = saved && (!emptied || saved.txHash.toLowerCase() === recovery.txHash.toLowerCase())
  if (kept || !recoverable(record, fundingInFlight(record, await operationsNow(deps))))
    return { record, wait: "recovery" }
  const noted = await save(deps, record, { type: "recoverySeen", basis: record, recovery })
  return { record: noted, wait: "recovery" }
}

async function nothingLanding(
  deps: RotationFlowDeps,
  record: BackupRotationRecord,
): Promise<boolean> {
  const sipa = record.rotation?.sipa
  if (!sipa || record.fromBlock === undefined || record.sweep) return false
  if (fundingInFlight(record, await operationsNow(deps))) return false
  if (await deps.l1.sweep(sipa, record.fromBlock)) return false
  return !(await depositHeld(deps, sipa))
}

async function strandedStanding(
  deps: RotationFlowDeps,
  record: BackupRotationRecord,
): Promise<FlowResult> {
  const sipa = record.rotation?.sipa
  if (!sipa) return { record }
  const gone = sweepGone(record)
  const landing = fundingInFlight(record, await operationsNow(deps))
  if (!gone && (landing || (await depositHeld(deps, sipa)))) return { record }
  const recovery = gone ? undefined : await currentRecovery(deps, record)
  if (recovery && !(await recoverySettled(deps, recovery))) {
    return awaitRecovery(deps, record, recovery, true)
  }
  return { record: await save(deps, record, { type: "unstranded", basis: record, landing }) }
}

async function lateFunding(
  deps: RotationFlowDeps,
  record: BackupRotationRecord,
): Promise<FlowResult> {
  const sipa = record.rotation?.sipa
  if (!sipa || sweepGone(record)) return { record }
  const held =
    fundingInFlight(record, await operationsNow(deps)) ||
    record.unswept ||
    (await depositHeld(deps, sipa))
  if (!held) return { record }
  return { record: await save(deps, record, { type: "lateFunding", basis: record }) }
}

export type RecoveryState = "held" | "sent" | "recovered"

export function recoveryState(
  record: BackupRotationRecord,
  ops: OperationIndex,
): RecoveryState | undefined {
  if (record.phase === "recovered") return "recovered"
  if (!recoverable(record, fundingInFlight(record, ops))) return undefined
  return record.recovery ? "sent" : "held"
}

export async function noteRecovery(
  deps: Pick<RotationFlowDeps, "store" | "now" | "operations">,
  record: BackupRotationRecord,
  txHash: Hex,
): Promise<BackupRotationRecord> {
  const landing = fundingInFlight(record, await operationsNow(deps))
  return save(deps, record, { type: "recoveryNoted", txHash, landing })
}

export async function dismissRotation(
  deps: Pick<RotationFlowDeps, "store" | "now">,
  record: BackupRotationRecord,
): Promise<void> {
  const dismissed: RotationStep = { type: "dismissed", basis: record }
  if (record.phase === "done" && sweepWatched(record)) {
    await save(deps, record, dismissed)
    return
  }
  await deps.store.apply(record.owner, rotationEvent(deps, record, dismissed))
}

export async function cancelRotation(
  deps: Pick<RotationFlowDeps, "store" | "now" | "tracker" | "l1" | "operations">,
  record: BackupRotationRecord,
): Promise<void> {
  const current = await deps.store.get(record.owner)
  if (!current) return
  if (current.attemptId !== record.attemptId)
    throw new WalletError("backupPasskey.attemptGone", "the attempt moved on")
  const landing = fundingInFlight(current, await operationsNow(deps))
  if (landing) throw new WalletError("backupPasskey.fundingOpen", "a funding may still land")
  if (!cancellable(current, landing))
    throw new WalletError("backupPasskey.notCancellable", `${current.phase} cannot be cancelled`)
  const seen =
    current.attention === "corrupt"
      ? fundingEvidence(deps, current)
      : depositSeen(deps, current, fundingFloor(current.plan))
  if (await seen) {
    throw new WalletError(
      "backupPasskey.notCancellable",
      "money may have reached the deposit address",
    )
  }
  const { held, applied } = await deps.store.apply(
    record.owner,
    rotationEvent(deps, current, { type: "cancelled", basis: current, landing }),
  )
  if (applied || !held) return
  throw new WalletError("backupPasskey.recordMoved", "the record moved on")
}

export function publishDue(
  publish: BackupPublish | undefined,
  now: number,
): { due: true } | { due: false; at: number } {
  const lastAt = publish?.lastAt
  if (lastAt === undefined || now >= lastAt + PUBLISH_INTERVAL_MS) return { due: true }
  return { due: false, at: lastAt + PUBLISH_INTERVAL_MS }
}

export async function recordPublishSend(
  deps: Pick<RotationFlowDeps, "store" | "now">,
  record: BackupRotationRecord,
): Promise<BackupRotationRecord> {
  return save(deps, record, { type: "publishSent", sipa: record.rotation?.sipa })
}

export async function recordPublishLanded(
  deps: Pick<RotationFlowDeps, "store" | "now">,
  record: BackupRotationRecord,
  l2Block: number,
): Promise<BackupRotationRecord> {
  return save(deps, record, { type: "publishLanded", sipa: record.rotation?.sipa, l2Block })
}

export function publishLanded(record: BackupRotationRecord, since: number): boolean {
  return (record.publish?.history ?? []).some((h) => h.l2Block >= since)
}
