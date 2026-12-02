// @vitest-environment node
/**
 * The move send's Transition: every event over every state a chunk or a paylink refund can hold,
 * and what an applied event writes beyond the send, a refused cover and a closed prompt. Then the
 * state each send reads as, joined to its latest try's Operation.
 */
import { describe, expect, it } from "vitest"
import type {
  BackupRotationRecord,
  LinkRefundRecord,
  MoveChunkRecord,
  MovePreauth,
} from "../../../src/engine/backup/backupRotations"
import {
  moveSendState,
  moveSendTransition,
  sendOperations,
  type MoveSendEvent,
  type MoveSendState,
} from "../../../src/engine/backup/moveSends"
import type { Failure } from "../../../src/engine/errors"
import { operationIndex } from "../../../src/engine/operations/operations"
import type {
  OperationRecord,
  OperationState,
} from "../../../src/engine/operations/operationTransition"
import { signedRecord, word } from "../../__test-helpers__/backupRotation"

type Send = MoveChunkRecord | LinkRefundRecord
type Lifecycle = Partial<Omit<Send, "token" | "amount" | "link">> & { skipped?: true }

/** The try the events name, another try, and the try that replaces one. */
const T = "op-1"
const OTHER = "op-2"
const NEXT = "op-3"
const INCLUSION = { blockNumber: 9, blockHash: "0xb9" }
const SPENT: Failure = { code: "backupPasskey.coverSpent", detail: "the intent is already used" }
const PREAUTH: MovePreauth = {
  funding: "attempt-1",
  batches: [{ intents: [word(0x31)], witness: "0x5a" }],
  sends: [
    { token: "tok", amount: "5", nonce: word(0x41), batch: 0 },
    { link: "link-2", nonce: word(0x42), batch: 0 },
  ],
}

const tried = { operationId: T, preauth: 0 }
const sent = { ...tried, expiresAtMs: 99 }
const included = { ...sent, inclusion: INCLUSION }
/** Every state a send can hold, `absent` before it is planned; each but `planned` rides cover 0. */
const STATES = {
  absent: undefined,
  planned: {},
  covered: { preauth: 0 },
  claimed: tried,
  claimedElsewhere: { operationId: OTHER, preauth: 0 },
  submitted: sent,
  submittedElsewhere: { ...sent, operationId: OTHER },
  included,
  reverted: { ...included, effect: "reverted" },
  mined: { ...included, checkpointed: true },
  skipped: { skipped: true, preauth: 0 },
} satisfies Record<string, Lifecycle | undefined>
type State = keyof typeof STATES

const read = { operationId: T }
const at = { chunk: 0 }
/** Each event, and the state it leaves per state it applies to; it applies to no other. */
const EVENTS: {
  name: string
  event: (send: { chunk: number } | { refund: number }) => MoveSendEvent
  refundOnly?: true
  to: Partial<Record<State, Lifecycle>>
}[] = [
  {
    name: "planned with a cover",
    event: (send) =>
      "chunk" in send
        ? { type: "planned", send, plan: { token: "tok", amount: "5" }, cover: 0 }
        : { type: "planned", send, plan: { link: "link-1" }, cover: 0 },
    to: { absent: STATES.covered },
  },
  {
    name: "claimed",
    event: (send) => ({ type: "claimed", send, operationId: NEXT, read: undefined }),
    to: { planned: { operationId: NEXT }, covered: { operationId: NEXT, preauth: 0 } },
  },
  {
    name: "claimed over the try it read",
    event: (send) => ({ type: "claimed", send, operationId: NEXT, read: T }),
    to: {
      claimed: { operationId: NEXT, preauth: 0 },
      submitted: { operationId: NEXT, preauth: 0 },
    },
  },
  {
    name: "sent",
    event: (send) => ({ type: "sent", send, operationId: T, expiresAtMs: 99 }),
    to: { claimed: STATES.submitted },
  },
  {
    name: "failed",
    event: (send) => ({ type: "failed", send, operationId: T }),
    to: { claimed: STATES.covered },
  },
  {
    name: "failed, its cover refused",
    event: (send) => ({ type: "failed", send, operationId: T, refused: SPENT }),
    to: { claimed: STATES.planned },
  },
  {
    name: "failed, the prompt closed",
    event: (send) => ({ type: "failed", send, operationId: T, declined: true }),
    to: { claimed: STATES.covered },
  },
  {
    name: "failed over a link spent meanwhile",
    event: (send) => ({
      type: "failed",
      send: { refund: refundAt(send) },
      operationId: T,
      skipped: true,
    }),
    refundOnly: true,
    to: { claimed: STATES.skipped },
  },
  {
    name: "skipped",
    event: (send) => ({ type: "skipped", send: { refund: refundAt(send) }, read: undefined }),
    refundOnly: true,
    to: { planned: { skipped: true }, covered: STATES.skipped },
  },
  {
    name: "skipped over the try it read",
    event: (send) => ({ type: "skipped", send: { refund: refundAt(send) }, read: T }),
    refundOnly: true,
    to: { claimed: STATES.skipped, submitted: STATES.skipped },
  },
  {
    name: "included",
    event: (send) => ({
      ...read,
      send,
      type: "included",
      inclusion: INCLUSION,
      reverted: false,
      checkpointed: false,
    }),
    to: {
      claimed: { ...tried, inclusion: INCLUSION },
      submitted: included,
      included,
      reverted: included,
    },
  },
  {
    name: "included, reverted",
    event: (send) => ({
      ...read,
      send,
      type: "included",
      inclusion: INCLUSION,
      reverted: true,
      checkpointed: false,
    }),
    to: {
      claimed: { ...tried, inclusion: INCLUSION, effect: "reverted" },
      submitted: STATES.reverted,
      included: STATES.reverted,
      reverted: STATES.reverted,
    },
  },
  {
    name: "included in a checkpoint",
    event: (send) => ({
      ...read,
      send,
      type: "included",
      inclusion: INCLUSION,
      reverted: false,
      checkpointed: true,
    }),
    to: {
      claimed: { ...tried, inclusion: INCLUSION, checkpointed: true },
      submitted: STATES.mined,
      included: STATES.mined,
      reverted: STATES.mined,
    },
  },
  {
    name: "included in a checkpoint, reverted",
    event: (send) => ({
      ...read,
      send,
      type: "included",
      inclusion: INCLUSION,
      reverted: true,
      checkpointed: true,
    }),
    to: replannedFrom(["claimed", "submitted", "included", "reverted"]),
  },
  {
    name: "mined",
    event: (send) => ({ ...read, send, type: "mined" }),
    to: {
      claimed: { ...tried, checkpointed: true },
      submitted: { ...sent, checkpointed: true },
      included: STATES.mined,
      reverted: STATES.mined,
    },
  },
  {
    name: "dropped",
    event: (send) => ({ ...read, send, type: "dropped" }),
    to: replannedFrom(["claimed", "submitted", "included", "reverted"]),
  },
  {
    name: "rejected",
    event: (send) => ({ type: "rejected", send, operationId: T }),
    to: replannedFrom(["submitted"]),
  },
  {
    name: "rejected, its cover refused",
    event: (send) => ({ type: "rejected", send, operationId: T, refused: SPENT }),
    to: { submitted: STATES.planned },
  },
  {
    name: "rejected over a link spent meanwhile",
    event: (send) => ({
      type: "rejected",
      send: { refund: refundAt(send) },
      operationId: T,
      skipped: true,
    }),
    refundOnly: true,
    to: { submitted: STATES.skipped },
  },
  {
    name: "pending",
    event: (send) => ({ ...read, send, type: "pending" }),
    to: { included: STATES.submitted, reverted: STATES.submitted },
  },
]

/** `states` planned again, keeping the cover they ride. */
function replannedFrom(states: State[]): Partial<Record<State, Lifecycle>> {
  return Object.fromEntries(states.map((state) => [state, STATES.covered]))
}

function refundAt(send: { chunk: number } | { refund: number }): number {
  if (!("refund" in send)) throw new Error("a refund event over a chunk")
  return send.refund
}

const KINDS = {
  chunk: {
    identity: { token: "tok", amount: "5" },
    record: (send: Send | undefined) =>
      signedRecord("rerooted", {
        preauth: PREAUTH,
        move: {
          runs: [
            {
              plannedAt: 1,
              m: 1,
              depositBound: false,
              chunks: send ? [send as MoveChunkRecord] : [],
            },
          ],
        },
      }),
    at,
    sendOf: (r: BackupRotationRecord) => r.move?.runs.at(-1)?.chunks[0],
    declined: (r: BackupRotationRecord) => r.move?.runs.at(-1)?.declined,
  },
  refund: {
    identity: { link: "link-1" },
    record: (send: Send | undefined) =>
      signedRecord("rerooted", {
        preauth: PREAUTH,
        refunds: { links: send ? [send as LinkRefundRecord] : [] },
      }),
    at: { refund: 0 },
    sendOf: (r: BackupRotationRecord) => r.refunds?.links[0],
    declined: (r: BackupRotationRecord) => r.refunds?.declined,
  },
}

const cases = (Object.keys(KINDS) as (keyof typeof KINDS)[]).flatMap((kind) =>
  EVENTS.filter((e) => kind === "refund" || !e.refundOnly).flatMap((e) =>
    (Object.keys(STATES) as State[])
      .filter((state) => kind === "refund" || state !== "skipped")
      .map((state) => ({ kind, event: e.name, state, e })),
  ),
)

describe("moveSendTransition", () => {
  it.each(cases)("$kind: $event over $state", ({ kind, state, e }) => {
    const k = KINDS[kind]
    const lifecycle: Lifecycle | undefined = STATES[state]
    const record = k.record(lifecycle && ({ ...k.identity, ...lifecycle } as Send))
    const next = moveSendTransition(record, e.event(k.at))
    const to = e.to[state]
    if (!to) {
      expect(next).toBeUndefined()
      return
    }
    expect(next && k.sendOf(next)).toEqual({ ...k.identity, ...to })
    expect(next && k.declined(next)).toBe(e.name === "failed, the prompt closed" || undefined)
    expect(next?.preauth).toEqual(
      e.name.endsWith("its cover refused")
        ? { ...PREAUTH, sends: [{ ...PREAUTH.sends[0], failure: SPENT }, PREAUTH.sends[1]] }
        : PREAUTH,
    )
  })

  it("plans a send only at the end of its list", () => {
    const mined = { token: "tok", amount: "5", ...STATES.mined }
    const record = KINDS.chunk.record(mined)
    const plan = { token: "tok", amount: "6" }
    expect(
      moveSendTransition(record, { type: "planned", send: { chunk: 2 }, plan }),
    ).toBeUndefined()
    const next = moveSendTransition(record, { type: "planned", send: { chunk: 1 }, plan })
    expect(next?.move?.runs.at(-1)?.chunks).toEqual([mined, plan])
  })

  it.each((Object.keys(STATES) as State[]).filter((s) => s !== "planned" && s !== "skipped"))(
    "trims no chunk that is %s",
    (state) => {
      const lifecycle: Lifecycle | undefined = STATES[state]
      const record = KINDS.chunk.record(
        lifecycle && ({ ...KINDS.chunk.identity, ...lifecycle } as Send),
      )
      expect(moveSendTransition(record, { type: "trimmed", send: at })).toBeUndefined()
    },
  )

  it("trims a planned chunk with no cover out of the run, keeping the others in order", () => {
    const mined = { token: "tok", amount: "4", ...STATES.mined }
    const trim = { token: "tok", amount: "5" }
    const covered = { token: "tok", amount: "6", preauth: 0 }
    const record = KINDS.chunk.record(mined)
    const run = record.move!.runs[0]!
    const three = { ...record, move: { runs: [{ ...run, chunks: [mined, trim, covered] }] } }
    const next = moveSendTransition(three, { type: "trimmed", send: { chunk: 1 } })
    expect(next?.move?.runs.at(-1)?.chunks).toEqual([mined, covered])
    expect(next?.move?.runs.at(-1)?.m).toBe(run.m)
  })

  it("refuses no cover for a send that rides none", () => {
    const record = KINDS.chunk.record({ token: "tok", amount: "5", operationId: T })
    const next = moveSendTransition(record, {
      type: "failed",
      send: at,
      operationId: T,
      refused: SPENT,
    })
    expect(next?.preauth).toEqual(PREAUTH)
    expect(next && KINDS.chunk.sendOf(next)).toEqual({ token: "tok", amount: "5" })
  })
})

/** Try `T`'s Operation in `state`, with a hash once it was sent. */
const op = (state: OperationState, hashed = state !== "local"): OperationRecord =>
  ({
    operationId: T,
    flow: "backup-move",
    summary: "",
    state,
    startedAt: 1,
    ...(hashed && { txHash: word(0x77) }),
  } as OperationRecord)

/** Each send's saved fields with its try's Operation, and the state it reads as. */
const JOINED: { name: string; send: Lifecycle; op?: OperationRecord; reads: MoveSendState }[] = [
  { name: "never tried", send: STATES.covered, reads: "planned" },
  { name: "a checkpoint holds it", send: STATES.mined, op: op("failed"), reads: "mined" },
  { name: "a block holds it", send: STATES.included, op: op("failed"), reads: "included" },
  { name: "its link was spent", send: STATES.skipped, reads: "skipped" },
  { name: "proving", send: STATES.claimed, op: op("local"), reads: "claimed" },
  { name: "proving, its hash out", send: STATES.claimed, op: op("local", true), reads: "claimed" },
  {
    name: "its hash on the Operation alone",
    send: STATES.claimed,
    op: op("sent"),
    reads: "submitted",
  },
  { name: "sent", send: STATES.submitted, op: op("sent"), reads: "submitted" },
  {
    name: "settled, no block read yet",
    send: STATES.submitted,
    op: op("settled"),
    reads: "submitted",
  },
  {
    name: "failed before its hash",
    send: STATES.claimed,
    op: op("failed", false),
    reads: "planned",
  },
  {
    name: "failed with its hash on the Operation alone",
    send: STATES.claimed,
    op: op("failed"),
    reads: "planned",
  },
  {
    name: "failed after the node may have taken it",
    send: STATES.submitted,
    op: op("failed"),
    reads: "submitted",
  },
  { name: "its Operation gone before its hash", send: STATES.claimed, reads: "planned" },
]

describe("moveSendState", () => {
  it.each(JOINED)("$name reads $reads", ({ send, op: record, reads }) => {
    const ops = operationIndex(record ? [record] : [])
    expect(moveSendState({ token: "tok", amount: "5", ...send } as Send, ops)).toBe(reads)
  })
})

describe("sendOperations", () => {
  it("names each Operation a chunk of any run or a refund names until it is checkpointed or skipped", () => {
    const chunk = (send: Lifecycle) => ({ token: "tok", amount: "5", ...send })
    const record = signedRecord("rerooted", {
      move: {
        runs: [
          {
            plannedAt: 1,
            m: 1,
            depositBound: false,
            chunks: [chunk({ ...sent, operationId: "earlier" })],
          },
          {
            plannedAt: 2,
            m: 3,
            depositBound: false,
            chunks: [
              chunk({ ...included, operationId: "included" }),
              chunk(STATES.mined),
              chunk({}),
            ],
          },
        ],
      },
      refunds: {
        links: [
          { link: "link-1", ...sent, operationId: "refund" },
          { link: "link-2", operationId: "skipped", skipped: true },
        ],
      },
    })
    expect(sendOperations(record)).toEqual(["earlier", "included", "refund"])
  })
})
