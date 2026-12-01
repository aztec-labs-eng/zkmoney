// @vitest-environment node
/** The backup rotation record's one Transition, from the balance move to the attempt's end. */
import { describe, expect, it } from "vitest"
import type {
  BackupRotationRecord,
  MoveChunkRecord,
  MoveRun,
} from "../../../src/engine/backup/backupRotations"
import type { MoveSendEvent } from "../../../src/engine/backup/moveSends"
import {
  rotationTransition,
  type HeldSendEvent,
  type RotationEvent,
  type RotationStep,
} from "../../../src/engine/backup/rotationTransition"
import { funding, signedRecord, storedRotation, word } from "../../__test-helpers__/backupRotation"

const AT = 500
const SWEEP = { index: "3", blockNumber: 90, blockHash: word(60), credited: "1400" }
const PREAUTH = { funding: "attempt-1", batches: [], sends: [] }

/** `step` for attempt-1, at `AT`. */
const on = (record: BackupRotationRecord, step: RotationStep) =>
  rotationTransition(record, { ...step, attemptId: "attempt-1", at: AT } as RotationEvent)

const chunk = (over: Partial<MoveChunkRecord> = {}): MoveChunkRecord => ({
  token: "tok",
  amount: "5",
  ...over,
})
const run = (chunks: MoveChunkRecord[], over: Partial<MoveRun> = {}): MoveRun => ({
  plannedAt: 1,
  m: chunks.length,
  depositBound: false,
  chunks,
  ...over,
})
const moving = (runs: MoveRun[], over: Partial<BackupRotationRecord> = {}) =>
  signedRecord("rerooted", { move: { runs }, ...over })
const SENT = chunk({ operationId: "op-1", expiresAtMs: 99 })
const MINED = { inclusion: { blockNumber: 9, blockHash: word(81) }, checkpointed: true as const }

const parked = (
  suspended: BackupRotationRecord["phase"],
  attention: NonNullable<BackupRotationRecord["attention"]>,
  over: Partial<BackupRotationRecord> = {},
) => signedRecord("attention", { attention, suspended, heldAt: 1, ...over })

describe("the move", () => {
  it("reads the latest run's chunks while the runs read as the step saw them", () => {
    const record = moving([run([SENT])])
    const mined: MoveSendEvent = { type: "mined", send: { chunk: 0 }, operationId: "op-1" }
    const read = on(record, { type: "chunksRead", events: [mined], basis: record })
    expect(read?.move?.runs[0]?.chunks[0]?.checkpointed).toBe(true)
    const replanned = moving([run([SENT]), run([chunk()])])
    expect(on(replanned, { type: "chunksRead", events: [mined], basis: record })).toBeUndefined()
  })

  it("cuts the run's uncovered planned chunks again, after the landed and the covered ones", () => {
    const landed = chunk({ operationId: "op-1", expiresAtMs: 99, ...MINED })
    const covered = chunk({ preauth: 0 })
    const record = moving([run([landed, chunk({ amount: "7" }), covered], { declined: true })])
    const recut = [{ token: "tok", amount: "6" }]
    const planned = [1]
    const next = on(record, { type: "runRecut", planned, recut, depositBound: true, basis: record })
    expect(next?.move?.runs).toEqual([
      run([landed, covered, chunk({ amount: "6" })], { depositBound: true, declined: true }),
    ])
    // Nothing left to send drops the decline with the chunks it held.
    const emptied = on(record, {
      type: "runRecut",
      planned,
      recut: [],
      depositBound: false,
      basis: record,
    })
    expect(emptied?.move?.runs.at(-1)).toEqual(run([landed, covered]))
    const none = moving([])
    expect(
      on(none, { type: "runRecut", planned: [], recut, depositBound: false, basis: none }),
    ).toBeUndefined()
  })

  it("plans a fresh run at rerooted, each chunk riding its covered send", () => {
    const record = signedRecord("moved", { move: { runs: [run([chunk(MINED)])] } })
    const chunks = [
      { plan: { token: "tok", amount: "3" }, cover: 1 },
      { plan: { token: "tok", amount: "4" } },
    ]
    const next = on(record, { type: "runPlanned", chunks, depositBound: true, basis: record })!
    expect(next.phase).toBe("rerooted")
    expect(next.move?.runs[1]).toEqual({
      plannedAt: AT,
      m: 2,
      depositBound: true,
      chunks: [chunk({ amount: "3", preauth: 1 }), chunk({ amount: "4" })],
    })
  })

  it("moves a rerooted record on once its run is included, and leaves a moved one there", () => {
    expect(on(moving([run([SENT])]), { type: "runIncluded" })?.phase).toBe("moved")
    const moved = signedRecord("moved")
    expect(on(moved, { type: "runIncluded" })).toEqual({ ...moved, updatedAt: AT })
  })

  it("writes a send through the move sends' Transition, over the sends it read when it names them", () => {
    const record = moving([run([chunk()])])
    const claimed: MoveSendEvent = {
      type: "claimed",
      send: { chunk: 0 },
      operationId: "op-1",
      read: undefined,
    }
    const next = on(record, { type: "moveSend", event: claimed, basis: record })
    expect(next?.move?.runs[0]?.chunks[0]).toEqual(chunk({ operationId: "op-1" }))
    const mined = moving([run([chunk(MINED)])])
    expect(on(mined, { type: "moveSend", event: claimed, basis: mined })).toBeUndefined()
    const recut = moving([run([chunk(), chunk()])])
    expect(on(recut, { type: "moveSend", event: claimed, basis: record })).toBeUndefined()
    // A refund's send is judged over the refunds alone.
    const refunds = signedRecord("rerooted", { refunds: { links: [{ link: "l1" }] } })
    const refund: MoveSendEvent = { ...claimed, send: { refund: 0 } }
    const planned = { ...refunds, move: { runs: [run([chunk()])] } }
    const taken = on(planned, { type: "moveSend", event: refund, basis: refunds })
    expect(taken?.refunds?.links[0]?.operationId).toBe("op-1")
  })

  it("writes what the try holding a chunk learned, only while that try's Operation holds the chunk", () => {
    const held = moving([run([chunk({ operationId: "op-1" })])])
    const sent: HeldSendEvent = {
      type: "sent",
      send: { chunk: 0 },
      operationId: "op-1",
      expiresAtMs: 99,
    }
    expect(on(held, { type: "heldSend", event: sent })?.move?.runs[0]?.chunks[0]).toEqual(SENT)
    expect(on(held, { type: "heldSend", event: { ...sent, operationId: "op-2" } })).toBeUndefined()
    const rejected: HeldSendEvent = { type: "rejected", send: { chunk: 0 }, operationId: "op-2" }
    expect(on(moving([run([SENT])]), { type: "heldSend", event: rejected })).toBeUndefined()
    const replanned = on(moving([run([SENT])]), {
      type: "heldSend",
      event: { ...rejected, operationId: "op-1" },
    })
    expect(replanned?.move?.runs[0]?.chunks[0]).toEqual(chunk())
  })

  it("lists the open paylinks once, before any run, each riding the covered send that names it", () => {
    const covering = { nonce: word(90), batch: 0, link: "l2" }
    const record = signedRecord("rerooted", { preauth: { ...PREAUTH, sends: [covering] } })
    const next = on(record, { type: "refundsListed", links: ["l1", "l2"], basis: record })
    expect(next?.refunds).toEqual({
      links: [{ link: "l1" }, { link: "l2", preauth: 0 }],
    })
    const planned = { ...record, move: { runs: [run([chunk()])] } }
    expect(on(planned, { type: "refundsListed", links: ["l1"], basis: planned })).toBeUndefined()
  })

  it("reads the refunds, keeping a closed prompt only while a refund is left to send", () => {
    const submitted = { link: "l1", operationId: "op-1", expiresAtMs: 99 }
    const mined: MoveSendEvent = { type: "mined", send: { refund: 0 }, operationId: "op-1" }
    const left = signedRecord("rerooted", {
      refunds: { declined: true, links: [submitted, { link: "l2" }] },
    })
    const read = { type: "refundsRead", events: [mined], left: true, basis: left } as const
    expect(on(left, read)?.refunds).toEqual({
      declined: true,
      links: [{ ...submitted, checkpointed: true }, { link: "l2" }],
    })
    const last = signedRecord("rerooted", { refunds: { declined: true, links: [submitted] } })
    expect(
      on(last, { type: "refundsRead", events: [mined], left: false, basis: last })?.refunds,
    ).toEqual({ links: [{ ...submitted, checkpointed: true }] })
  })

  it("opens a closed prompt again once the user asks", () => {
    const record = moving([run([chunk()], { declined: true })], {
      refunds: { declined: true, links: [] },
    })
    const next = on(record, { type: "declineCleared" })!
    expect(next.move?.runs[0]?.declined).toBeUndefined()
    expect(next.refunds?.declined).toBeUndefined()
    expect(on(moving([run([chunk()])]), { type: "declineCleared" })).toBeUndefined()
  })
})

describe("the attempt's end", () => {
  it("ends the move at done without its signature, its envelopes or its moves' pre-authorization", () => {
    const record = signedRecord("moved", {
      fundings: [funding({ outcome: "swept" })],
      preauth: PREAUTH,
    })
    const done = on(record, { type: "finished", held: false, landing: false, basis: record })!
    expect(done.phase).toBe("done")
    expect(done.preauth).toBeUndefined()
    expect(done.backup).not.toHaveProperty("envelopeHex")
    expect(done.rotation).not.toHaveProperty("signature")
    expect(done.rotation).not.toHaveProperty("sharedSecretSalt")
    expect(done.rotation?.add).not.toHaveProperty("envelope")
    const recut = signedRecord("moved", { move: { runs: [run([chunk()])] } })
    expect(
      on(recut, { type: "finished", held: false, landing: false, basis: record }),
    ).toBeUndefined()
  })

  it("parks a finished move stranded while money is held or may land, but not while the sweep is gone", () => {
    const held = signedRecord("moved")
    expect(on(held, { type: "finished", held: true, landing: false, basis: held })).toMatchObject({
      phase: "attention",
      attention: "stranded",
      suspended: "done",
      unswept: true,
      heldAt: AT,
    })
    const landing = signedRecord("moved", { fundings: [funding({ outcome: "mined" })] })
    const parkedDone = on(landing, {
      type: "finished",
      held: false,
      landing: true,
      basis: landing,
    })!
    expect(parkedDone).toMatchObject({ phase: "attention", attention: "stranded" })
    expect(parkedDone.rotation?.sharedSecretSalt).toBe(storedRotation().sharedSecretSalt)
    const gone = signedRecord("moved", { sweep: { ...SWEEP, recheck: "gone" } })
    expect(on(gone, { type: "finished", held: true, landing: true, basis: gone })).toMatchObject({
      phase: "done",
      unswept: true,
    })
  })

  it("returns a parked record to the phase it left, a stranded one without its recovery", () => {
    const route = parked("funded", "route")
    expect(on(route, { type: "lifted", basis: route })).toMatchObject({
      phase: "funded",
      attention: undefined,
      suspended: undefined,
    })
    const stranded = parked("done", "stranded", { recovery: { txHash: word(62) } })
    expect(on(stranded, { type: "lifted", basis: stranded })?.recovery).toBeUndefined()
    const lost = signedRecord("attention", { attention: "route" })
    expect(on(lost, { type: "lifted", basis: lost })).toBeUndefined()
  })

  it("returns a stranded record to the phase it left once nothing is held there, stripped again", () => {
    const stranded = parked("done", "stranded", { unswept: true, preauth: PREAUTH })
    const next = on(stranded, { type: "unstranded", landing: false, basis: stranded })!
    expect(next).toMatchObject({ phase: "done", unswept: undefined, attention: undefined })
    expect(next.preauth).toBeUndefined()
    expect(next.rotation).not.toHaveProperty("sharedSecretSalt")
  })

  it("ends a recovered attempt at recovered, the recovery kept as the one that ended it", () => {
    const stranded = parked("funded", "stranded", { unswept: true })
    const recovery = { txHash: word(62) }
    const next = on(stranded, { type: "recovered", recovery, landing: false, basis: stranded })!
    expect(next).toMatchObject({ phase: "recovered", recovery, recovered: recovery })
    expect(next.unswept).toBeUndefined()
    expect(next.rotation).not.toHaveProperty("signature")
  })

  it("keeps the recovery read from the chain, and drops it when new money lands", () => {
    const stranded = parked("done", "stranded")
    const recovery = { txHash: word(62) }
    const seen = on(stranded, { type: "recoverySeen", recovery, basis: stranded })!
    expect(seen.recovery).toEqual(recovery)
    const done = signedRecord("done", { recovery })
    expect(on(done, { type: "lateFunding", basis: done })).toMatchObject({
      phase: "attention",
      attention: "stranded",
      suspended: "done",
      recovery: undefined,
    })
  })

  it("notes the user's recovery only where a recovery is offered", () => {
    const noted: RotationStep = { type: "recoveryNoted", txHash: word(63), landing: false }
    expect(on(parked("done", "stranded"), noted)?.recovery).toEqual({ txHash: word(63) })
    expect(on(parked("published", "corrupt"), noted)).toBeUndefined()
    const gone = parked("done", "stranded", { sweep: { ...SWEEP, recheck: "gone" } })
    expect(on(gone, noted)).toBeUndefined()
  })

  it("drops a dismissed record, or marks it while its sweep is watched and drops it once not", () => {
    const done = signedRecord("done")
    expect(on(done, { type: "dismissed", basis: done })).toBeNull()
    const watched = signedRecord("done", { sweep: { ...SWEEP, recheck: "gone" } })
    const dismissed = on(watched, { type: "dismissed", basis: watched })!
    expect(dismissed.dismissed).toBe(true)
    expect(on(dismissed, { type: "watchClosed", basis: dismissed })).toBeUndefined()
    const deep = { ...dismissed, sweep: { ...SWEEP, recheck: "deep" as const } }
    expect(on(deep, { type: "watchClosed", basis: deep })).toBeNull()
    const unswept = { ...deep, unswept: true as const }
    expect(on(unswept, { type: "watchClosed", basis: unswept })).toBeUndefined()
  })

  it("drops a cancelled attempt only while it can be cancelled", () => {
    const signed = signedRecord("signed")
    expect(on(signed, { type: "cancelled", landing: false, basis: signed })).toBeNull()
    const published = signedRecord("published", { fundings: [funding()] })
    expect(on(published, { type: "cancelled", landing: false, basis: published })).toBeNull()
    expect(on(published, { type: "cancelled", landing: true, basis: published })).toBeUndefined()
    const moved = signedRecord("moved")
    expect(on(moved, { type: "cancelled", landing: false, basis: moved })).toBeUndefined()
  })
})
