// @vitest-environment node
/**
 * The move send's Transition: every event over every state a chunk or a paylink refund can hold,
 * and what an applied event writes beyond the send, a refused cover and a closed prompt.
 */
import { describe, expect, it } from "vitest"
import type {
  BackupRotationRecord,
  LinkRefundRecord,
  MoveChunkRecord,
  MovePreauth,
} from "../../../src/engine/backup/backupRotations"
import { moveSendTransition, type MoveSendEvent } from "../../../src/engine/backup/moveSends"
import type { Failure } from "../../../src/engine/errors"
import { signedRecord, word } from "../../__test-helpers__/backupRotation"

type Send = MoveChunkRecord | LinkRefundRecord
type Lifecycle = Partial<Omit<Send, "token" | "amount" | "link">>

const H = word(0x77)
const CLAIM = { id: "c1", session: "life-1" }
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

const sent = { txHash: H, expiresAtMs: 99, preauth: 0 }
const included = { ...sent, state: "included", inclusion: INCLUSION } as const
/** Every state a send can hold, `absent` before it is planned; each but `planned` rides cover 0. */
const STATES = {
  absent: undefined,
  planned: { state: "planned" },
  covered: { state: "planned", preauth: 0 },
  claimed: { state: "claimed", claim: CLAIM, preauth: 0 },
  claimedElsewhere: { state: "claimed", claim: { id: "c2", session: "life-1" }, preauth: 0 },
  claimedBefore: { state: "claimed", claim: { id: "c0", session: "life-0" }, preauth: 0 },
  submitted: { ...sent, state: "submitted" },
  submittedElsewhere: { ...sent, state: "submitted", txHash: word(0x78) },
  included,
  reverted: { ...included, effect: "reverted" },
  mined: { ...included, state: "mined" },
  skipped: { state: "skipped", preauth: 0 },
} satisfies Record<string, Lifecycle | undefined>
type State = keyof typeof STATES

const read = { txHash: H }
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
    event: (send) => ({ type: "claimed", send, claim: CLAIM }),
    to: { planned: { state: "claimed", claim: CLAIM }, covered: STATES.claimed },
  },
  {
    name: "sent",
    event: (send) => ({ type: "sent", send, claim: "c1", txHash: H, expiresAtMs: 99 }),
    to: { claimed: STATES.submitted },
  },
  {
    name: "failed",
    event: (send) => ({ type: "failed", send, claim: "c1" }),
    to: { claimed: STATES.covered },
  },
  {
    name: "failed, its cover refused",
    event: (send) => ({ type: "failed", send, claim: "c1", refused: SPENT }),
    to: { claimed: STATES.planned },
  },
  {
    name: "failed, the prompt closed",
    event: (send) => ({ type: "failed", send, claim: "c1", declined: true }),
    to: { claimed: STATES.covered },
  },
  {
    name: "failed over a link spent meanwhile",
    event: (send) => ({
      type: "failed",
      send: { refund: refundAt(send) },
      claim: "c1",
      skipped: true,
    }),
    refundOnly: true,
    to: { claimed: STATES.skipped },
  },
  {
    name: "skipped",
    event: (send) => ({ type: "skipped", send: { refund: refundAt(send) } }),
    refundOnly: true,
    to: { planned: { state: "skipped" }, covered: STATES.skipped },
  },
  {
    name: "released by this life",
    event: (send) => ({ type: "released", send, session: "life-1" }),
    to: { claimedBefore: STATES.covered },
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
    to: { submitted: included, included, reverted: included },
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
    to: replannedFrom(["submitted", "included", "reverted"]),
  },
  {
    name: "mined",
    event: (send) => ({ ...read, send, type: "mined" }),
    to: {
      submitted: { ...sent, state: "mined" },
      included: STATES.mined,
      reverted: STATES.mined,
    },
  },
  {
    name: "dropped",
    event: (send) => ({ ...read, send, type: "dropped" }),
    to: replannedFrom(["submitted", "included", "reverted"]),
  },
  {
    name: "rejected",
    event: (send) => ({ type: "rejected", send, txHash: H }),
    to: replannedFrom(["submitted"]),
  },
  {
    name: "rejected, its cover refused",
    event: (send) => ({ type: "rejected", send, txHash: H, refused: SPENT }),
    to: { submitted: STATES.planned },
  },
  {
    name: "rejected over a link spent meanwhile",
    event: (send) => ({
      type: "rejected",
      send: { refund: refundAt(send) },
      txHash: H,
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
    const record = KINDS.chunk.record({ token: "tok", amount: "5", state: "mined", txHash: H })
    const plan = { token: "tok", amount: "6" }
    expect(
      moveSendTransition(record, { type: "planned", send: { chunk: 2 }, plan }),
    ).toBeUndefined()
    const next = moveSendTransition(record, { type: "planned", send: { chunk: 1 }, plan })
    expect(next?.move?.runs.at(-1)?.chunks).toEqual([
      { token: "tok", amount: "5", state: "mined", txHash: H },
      { ...plan, state: "planned" },
    ])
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
    const mined = { token: "tok", amount: "4", state: "mined", txHash: H } as const
    const trim = { token: "tok", amount: "5", state: "planned" } as const
    const covered = { token: "tok", amount: "6", state: "planned", preauth: 0 } as const
    const record = KINDS.chunk.record(mined)
    const run = record.move!.runs[0]!
    const three = { ...record, move: { runs: [{ ...run, chunks: [mined, trim, covered] }] } }
    const next = moveSendTransition(three, { type: "trimmed", send: { chunk: 1 } })
    expect(next?.move?.runs.at(-1)?.chunks).toEqual([mined, covered])
    expect(next?.move?.runs.at(-1)?.m).toBe(run.m)
  })

  it("refuses no cover for a send that rides none", () => {
    const record = KINDS.chunk.record({ token: "tok", amount: "5", state: "claimed", claim: CLAIM })
    const next = moveSendTransition(record, {
      type: "failed",
      send: at,
      claim: "c1",
      refused: SPENT,
    })
    expect(next?.preauth).toEqual(PREAUTH)
    expect(next && KINDS.chunk.sendOf(next)).toEqual({
      token: "tok",
      amount: "5",
      state: "planned",
    })
  })
})
