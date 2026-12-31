// @vitest-environment node
/** The backup rotation record's one Transition, from the add's insert to the re-root. */
import { describe, expect, it } from "vitest"
import type { BackupRotationRecord } from "../../../src/engine/backup/backupRotations"
import {
  rotationTransition,
  type ResumeOutcome,
  type RotationEvent,
  type RotationStep,
} from "../../../src/engine/backup/rotationTransition"
import {
  addr,
  funding,
  PLAN,
  rotationRecord,
  signedRecord,
  storedRotation,
  unsentFunding,
  word,
} from "../../__test-helpers__/backupRotation"

const AT = 500
const SWEEP = { index: "3", blockNumber: 90, blockHash: word(60), credited: "1400" }

/** `step` for attempt `attemptId`, at `at`. */
const on = (
  record: BackupRotationRecord | undefined,
  step: RotationStep,
  { attemptId = "attempt-1", at = AT } = {},
) => rotationTransition(record, { ...step, attemptId, at } as RotationEvent)

/** `record` as another write left it: a funding entry the step never read. */
const moved = (record: BackupRotationRecord): BackupRotationRecord => ({
  ...record,
  fundings: [
    ...record.fundings,
    unsentFunding({ attemptId: "attempt-9", operationId: "withdraw-attempt-9" }),
  ],
})

const parked = (
  suspended: BackupRotationRecord["phase"],
  attention: NonNullable<BackupRotationRecord["attention"]>,
  over: Partial<BackupRotationRecord> = {},
) => signedRecord("attention", { attention, suspended, heldAt: 1, ...over })

describe("rotationTransition", () => {
  it("makes a record only where none is saved", () => {
    const record = rotationRecord()
    expect(rotationTransition(undefined, { type: "created", record })).toBe(record)
    const again = rotationRecord({ attemptId: "attempt-2" })
    expect(rotationTransition(record, { type: "created", record: again })).toBeUndefined()
  })

  it("takes no step for an attempt it does not hold", () => {
    const funded = signedRecord("funded")
    const step: RotationStep = { type: "appliedPending", basis: funded }
    expect(on(undefined, step)).toBeUndefined()
    expect(on(funded, step, { attemptId: "attempt-2" })).toBeUndefined()
  })

  it("stamps each step's time, and when the record entered its side state", () => {
    const funded = signedRecord("funded")
    const route = on(funded, { type: "parked", reason: "route", basis: funded })!
    expect(route).toMatchObject({
      phase: "attention",
      attention: "route",
      suspended: "funded",
      heldAt: AT,
      updatedAt: AT,
    })
    const still = on(route, { type: "parked", reason: "route", basis: route }, { at: 900 })!
    expect(still).toMatchObject({ heldAt: AT, updatedAt: 900 })
    const stranded = on(still, { type: "parked", reason: "stranded", basis: still }, { at: 950 })!
    expect(stranded).toMatchObject({ attention: "stranded", suspended: "funded", heldAt: 950 })
    const lifted = on(stranded, { type: "lifted", basis: stranded }, { at: 990 })!
    expect(lifted).toMatchObject({ phase: "funded", updatedAt: 990 })
    expect(lifted).not.toHaveProperty("heldAt")
  })

  it.each<[string, BackupRotationRecord, (basis: BackupRotationRecord) => RotationStep]>([
    ["appliedPending", signedRecord("published"), (basis) => ({ type: "appliedPending", basis })],
    ["parked", signedRecord("funded"), (basis) => ({ type: "parked", reason: "route", basis })],
    [
      "parked for a move refused for good",
      signedRecord("done"),
      (basis) => ({ type: "parked", reason: "move", basis }),
    ],
    [
      "parked for a corrupt change",
      signedRecord("published"),
      (basis) => ({ type: "parked", reason: "corrupt", basis }),
    ],
    ["conflicted", signedRecord("published"), (basis) => ({ type: "conflicted", basis })],
    ["restarted", signedRecord("signed"), (basis) => ({ type: "restarted", basis })],
    [
      "installed",
      signedRecord("funded"),
      (basis) => ({ type: "installed", blockHash: word(61), held: false, basis }),
    ],
    ["published", signedRecord("signed"), (basis) => ({ type: "published", basis })],
    ["depositFunded", signedRecord("published"), (basis) => ({ type: "depositFunded", basis })],
    [
      "fundingSeeded",
      signedRecord("published"),
      (basis) => ({ type: "fundingSeeded", entry: funding(), proverTip: 0n, basis }),
    ],
    [
      "swept",
      signedRecord("funded", { fundings: [funding()] }),
      (basis) => ({ type: "swept", sweep: SWEEP, fundings: basis.fundings, basis }),
    ],
    [
      "sweepLost",
      signedRecord("swept", { sweep: SWEEP }),
      (basis) => ({ type: "sweepLost", basis }),
    ],
    ["lifted", parked("funded", "route"), (basis) => ({ type: "lifted", basis })],
    [
      "unstranded",
      parked("done", "stranded"),
      (basis) => ({ type: "unstranded", landing: false, basis }),
    ],
    [
      "resumed",
      signedRecord("published"),
      (basis) => ({ type: "resumed", fundings: [], held: false, landing: false, basis }),
    ],
    [
      "recovered",
      parked("funded", "stranded"),
      (basis) => ({ type: "recovered", recovery: { txHash: word(62) }, landing: false, basis }),
    ],
    [
      "recoverySeen",
      parked("funded", "stranded"),
      (basis) => ({ type: "recoverySeen", recovery: { txHash: word(62) }, basis }),
    ],
    ["lateFunding", signedRecord("done"), (basis) => ({ type: "lateFunding", basis })],
    ["dismissed", signedRecord("done"), (basis) => ({ type: "dismissed", basis })],
    [
      "watchClosed",
      signedRecord("done", { dismissed: true }),
      (basis) => ({ type: "watchClosed", basis }),
    ],
    [
      "cancelled",
      signedRecord("signed"),
      (basis) => ({ type: "cancelled", landing: false, basis }),
    ],
  ])(
    "applies %s over the record the step read, and never once another write moved it",
    (_, record, step) => {
      expect(on(record, step(record))).not.toBeUndefined()
      expect(on(moved(record), step(record))).toBeUndefined()
    },
  )
})

describe("the add", () => {
  it("drops the attempt the add abandoned while nothing was sent for it", () => {
    const abandoned: RotationStep = { type: "abandoned" }
    expect(on(rotationRecord(), abandoned)).toBeNull()
    expect(on(signedRecord("signed"), abandoned)).toBeUndefined()
    const sent = rotationRecord({ fundings: [unsentFunding()] })
    expect(on(sent, abandoned)).toBeUndefined()
  })

  it("signs only a created record", () => {
    const signed: RotationStep = {
      type: "signed",
      plan: PLAN,
      rotation: storedRotation(),
      fromBlock: 50,
    }
    expect(on(rotationRecord(), signed)).toEqual({
      ...rotationRecord(),
      phase: "signed",
      plan: PLAN,
      rotation: storedRotation(),
      fromBlock: 50,
      updatedAt: AT,
    })
    expect(on(signedRecord("signed"), signed)).toBeUndefined()
  })
})

describe("the publish and the funding", () => {
  it("publishes a signed change, keeping the broadcasts it already counted", () => {
    const signed = signedRecord("signed")
    expect(on(signed, { type: "published", basis: signed })).toMatchObject({
      phase: "published",
      publish: { count: 0, history: [] },
    })
    const counted = signedRecord("signed", { publish: { count: 2, lastAt: 40, history: [] } })
    expect(on(counted, { type: "published", basis: counted })?.publish).toEqual(counted.publish)
  })

  it("counts each broadcast of the change it was sent for, and where it landed", () => {
    const record = signedRecord("published")
    const sipa = record.rotation!.sipa
    const sent = on(record, { type: "publishSent", sipa })!
    expect(sent.publish).toEqual({ count: 1, lastAt: AT, history: [] })
    const landing = { type: "publishLanded", sipa, l2Block: 12 } as const
    expect(on(sent, landing, { at: 600 })?.publish).toEqual({
      count: 1,
      lastAt: AT,
      l2Block: 12,
      history: [{ l2Block: 12, at: 600 }],
    })
    const other = addr(98)
    expect(on(record, { type: "publishSent", sipa: other })).toBeUndefined()
    expect(on(record, { ...landing, sipa: other })).toBeUndefined()
    expect(
      on(on(sent, landing)!, { type: "publishDropped", sipa: other, since: 0 }),
    ).toBeUndefined()
    // A change restarted meanwhile has no deposit address to publish.
    expect(on(rotationRecord(), { type: "publishSent", sipa: undefined })).toBeUndefined()
  })

  it("seeds a funding with the prover tip its send carries", () => {
    const tip = { ...PLAN, fundingAmount: "2400", proverTip: "400" }
    const record = signedRecord("published", { plan: tip })
    const entry = unsentFunding({ session: "life-1" })
    const tipped = on(record, { type: "fundingSeeded", entry, proverTip: 100n, basis: record })!
    expect(tipped.plan).toMatchObject({ fundingAmount: "2100", proverTip: "100" })
    expect(tipped.fundings).toEqual([entry])
    const untipped = on(record, { type: "fundingSeeded", entry, proverTip: 0n, basis: record })!
    expect(untipped.plan?.fundingAmount).toBe("2000")
    expect(untipped.plan).not.toHaveProperty("proverTip")
  })

  it("takes a funding's hash only while it is pending on a published record", () => {
    const hashed = (id = "attempt-1"): RotationStep => ({
      type: "fundingHashed",
      funding: id,
      expiresAtMs: 77,
      preauth: { batches: [], sends: [] },
    })
    const seeded = signedRecord("published", { fundings: [unsentFunding({ session: "life-1" })] })
    expect(on(seeded, hashed())).toMatchObject({
      phase: "funded",
      fundings: [{ ...unsentFunding({ session: "life-1" }), expiresAtMs: 77 }],
      preauth: { funding: "attempt-1", batches: [], sends: [] },
    })
    expect(on({ ...seeded, phase: "funded" }, hashed())).toBeUndefined()
    expect(on(seeded, hashed("attempt-2"))).toBeUndefined()
    const aborted = signedRecord("published", { fundings: [unsentFunding()] })
    expect(on(aborted, hashed())).toBeUndefined()
    const mined = signedRecord("published", { fundings: [funding({ outcome: "mined" })] })
    expect(on(mined, hashed())).toBeUndefined()
  })

  it("aborts a pending funding whose hash the tracker did not take, back at published", () => {
    const unstamped: RotationStep = { type: "fundingUnstamped", funding: "attempt-1" }
    const aborted = on(signedRecord("funded", { fundings: [funding()] }), unstamped)
    expect(aborted?.phase).toBe("published")
    expect(aborted?.fundings).toEqual([unsentFunding()])
    const published = signedRecord("published", { fundings: [funding()] })
    expect(on(published, unstamped)?.phase).toBe("published")
    const mined = signedRecord("funded", { fundings: [funding({ outcome: "mined" })] })
    expect(on(mined, unstamped)).toBeUndefined()
  })

  it("marks a send that threw before its hash as never sent, in the phase it is in", () => {
    const unsent: RotationStep = { type: "fundingUnsent", funding: "attempt-1", sent: false }
    const seeded = unsentFunding({ session: "life-1" })
    const published = signedRecord("published", { fundings: [seeded] })
    const never = on(published, unsent)
    expect(never?.phase).toBe("published")
    expect(never?.fundings).toEqual([unsentFunding()])
    // Its Operation still runs or holds the hash, as the event joins it: it may land.
    expect(on(published, { ...unsent, sent: true })).toBeUndefined()
    const mined = signedRecord("published", { fundings: [{ ...seeded, outcome: "mined" }] })
    expect(on(mined, unsent)).toBeUndefined()
    const hashed = signedRecord("funded", { fundings: [funding()] })
    expect(on(hashed, unsent)).toBeUndefined()
  })

  it("funds a record whose deposit address already holds the funding", () => {
    const published = signedRecord("published")
    expect(on(published, { type: "depositFunded", basis: published })?.phase).toBe("funded")
  })
})

describe("the sweep", () => {
  it("takes a settled sweep with the fundings as read, and drops the recovery it replaced", () => {
    const funded = signedRecord("funded", {
      fundings: [funding()],
      recovery: { txHash: word(50) },
    })
    const fundings = [funding({ outcome: "swept" })]
    expect(on(funded, { type: "swept", sweep: SWEEP, fundings, basis: funded })).toMatchObject({
      phase: "swept",
      sweep: SWEEP,
      fundings,
      recovery: undefined,
    })
  })

  it("takes a parked route out of its side state, and keeps a later phase where it is", () => {
    const route = parked("funded", "route")
    const swept = on(route, { type: "swept", sweep: SWEEP, fundings: [], basis: route })!
    expect(swept).toMatchObject({ phase: "swept", attention: undefined, suspended: undefined })
    expect(swept).not.toHaveProperty("heldAt")
    const rerooted = signedRecord("rerooted", { sweep: { ...SWEEP, blockHash: word(59) } })
    const reread: RotationStep = { type: "swept", sweep: SWEEP, fundings: [], basis: rerooted }
    expect(on(rerooted, reread)).toMatchObject({ phase: "rerooted", sweep: SWEEP })
  })

  it("sends a record whose sweep is gone back to funded, out of its side state", () => {
    const route = parked("swept", "route", { sweep: SWEEP })
    expect(on(route, { type: "sweepLost", basis: route })).toMatchObject({
      phase: "funded",
      sweep: undefined,
      attention: undefined,
    })
  })
})

describe("the re-root", () => {
  it("writes a checkpoint only while the record is in the phase the re-root started from", () => {
    const swept = signedRecord("swept", { reroot: { batch: word(70) } })
    const checkpoint = { type: "rerootCheckpointed", reroot: { switched: true } } as const
    expect(on(swept, { ...checkpoint, from: "swept" })?.reroot).toEqual({
      batch: word(70),
      switched: true,
    })
    expect(on(swept, { ...checkpoint, from: "installed" })).toBeUndefined()
  })

  it("keeps a one-key balance whose read failed, and takes each one read, a zero included", () => {
    const saved = [
      { token: "a", amount: "1" },
      { token: "B", amount: "2" },
    ]
    const swept = signedRecord("swept", { reroot: { oneKeyBalances: saved } })
    const balances = [{ token: "b", amount: "0" }]
    expect(on(swept, { type: "oneKeyRead", from: "swept", balances })?.reroot).toEqual({
      oneKeyBalances: [
        { token: "a", amount: "1" },
        { token: "b", amount: "0" },
      ],
    })
    expect(on(swept, { type: "oneKeyRead", from: "installed", balances })).toBeUndefined()
  })

  it("ends the re-root at rerooted, with its last checkpoint", () => {
    const installed = signedRecord("installed", { reroot: { batch: word(70) } })
    const rerooted = { type: "rerooted", reroot: { rebound: true } } as const
    expect(on(installed, { ...rerooted, from: "installed" })).toMatchObject({
      phase: "rerooted",
      reroot: { batch: word(70), rebound: true },
    })
    expect(on(installed, { ...rerooted, from: "swept" })).toBeUndefined()
  })
})

describe("judging the change", () => {
  it("parks a record over the reason it read, with the fundings the reconciliation read", () => {
    const funded = signedRecord("funded", { fundings: [funding()] })
    const fundings = [funding({ outcome: "mined" })]
    const stranded: RotationStep = { type: "parked", reason: "stranded", fundings, basis: funded }
    expect(on(funded, stranded)).toMatchObject({
      phase: "attention",
      attention: "stranded",
      suspended: "funded",
      fundings,
    })
    const move = moved(funded)
    expect(on(move, { type: "parked", reason: "move", basis: move })?.attention).toBe("move")
  })

  it("marks a conflict, and restarts a superseded change at created with the backup kept", () => {
    const route = parked("published", "route")
    expect(on(route, { type: "conflicted", basis: route })).toMatchObject({
      phase: "conflict",
      attention: undefined,
      suspended: undefined,
    })
    const published = signedRecord("published", { publish: { count: 1, history: [] } })
    expect(on(published, { type: "restarted", basis: published })).toMatchObject({
      phase: "created",
      plan: undefined,
      rotation: undefined,
      fromBlock: undefined,
      publish: undefined,
      backup: published.backup,
    })
  })

  it("installs a change that ran without this wallet's funding, marking money held at its address", () => {
    const funded = signedRecord("funded", { recovery: { txHash: word(50) } })
    const installed = { type: "installed", blockHash: word(61), basis: funded } as const
    expect(on(funded, { ...installed, held: true })).toMatchObject({
      phase: "installed",
      installed: { blockHash: word(61) },
      unswept: true,
      recovery: undefined,
    })
    expect(on(funded, { ...installed, held: false })).not.toHaveProperty("unswept")
  })

  it("leaves a change that ran and is not settled as it is, but for its time", () => {
    const published = signedRecord("published")
    expect(on(published, { type: "appliedPending", basis: published })).toEqual({
      ...published,
      updatedAt: AT,
    })
  })
})

describe("a resume", () => {
  it("takes the fundings as read and moves the phase, or the phase a parked record returns to", () => {
    const fundings = [funding({ outcome: "mined" })]
    const published = signedRecord("published", { fundings: [funding()] })
    const resumed = {
      type: "resumed",
      fundings,
      to: "funded",
      held: false,
      landing: false,
    } as const
    expect(on(published, { ...resumed, basis: published })).toMatchObject({
      phase: "funded",
      fundings,
    })
    const route = parked("published", "route", { fundings: [funding()] })
    expect(on(route, { ...resumed, basis: route })).toMatchObject({
      phase: "attention",
      suspended: "funded",
      heldAt: 1,
    })
  })

  it.each<[ResumeOutcome, Partial<BackupRotationRecord>]>([
    [
      { type: "swept", sweep: SWEEP },
      { phase: "swept", sweep: SWEEP },
    ],
    [
      { type: "installed", blockHash: word(61), held: true },
      { phase: "installed", unswept: true },
    ],
    [{ type: "stranded" }, { phase: "attention", attention: "stranded", suspended: "funded" }],
    [{ type: "corrupt" }, { phase: "attention", attention: "corrupt", suspended: "funded" }],
    [{ type: "conflicted" }, { phase: "conflict" }],
    [{ type: "restarted" }, { phase: "created", rotation: undefined }],
  ])("leaves the record where its reads end: %o", (outcome, fields) => {
    const published = signedRecord("published", { fundings: [funding()] })
    const resumed: RotationStep = {
      type: "resumed",
      fundings: published.fundings,
      to: "funded",
      outcome,
      held: false,
      landing: true,
      basis: published,
    }
    expect(on(published, resumed)).toMatchObject(fields)
  })

  it("takes a re-read sweep, and strips a finished record again with money held at its address", () => {
    const done = signedRecord("done", {
      sweep: { ...SWEEP, recheck: "gone" },
      fundings: [funding({ outcome: "swept" })],
      preauth: { funding: "attempt-1", batches: [], sends: [] },
    })
    const sweep = { ...SWEEP, recheck: "deep" as const }
    const resumed: RotationStep = {
      type: "resumed",
      fundings: done.fundings,
      sweep,
      held: true,
      landing: false,
      basis: done,
    }
    const next = on(done, resumed)!
    expect(next).toMatchObject({ phase: "done", sweep, unswept: true })
    expect(next.rotation).not.toHaveProperty("signature")
    expect(next.backup).not.toHaveProperty("envelopeHex")
    expect(next.preauth).toBeUndefined()
    expect(next.rotation?.sharedSecretSalt).toBe(storedRotation().sharedSecretSalt)
  })
})
