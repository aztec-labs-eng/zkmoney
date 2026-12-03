// @vitest-environment node
/**
 * The page's runs of the saved rotations: their one Transition, the drives they join with the
 * records the account owns, and the Selectors the Task and the views read off those drives.
 */
import { describe, expect, it } from "vitest"
import { WalletError } from "../../../src/engine/errors"
import {
  approvalWaiting,
  awaitsApproval,
  firstPasskeyRequired,
  ownedRotations,
  ownsRotation,
  resumeKey,
  rotationDrives,
  rotationPollMs,
  rotationPolls,
  rotationRuns,
  rotationRunTransition,
  rotationsDue,
  RESUME_POLL_MS,
  RESUME_POLL_SOON_MS,
  type RotationDrive,
  type RotationRun,
} from "../../../src/engine/backup/rotationDrives"
import type { BackupFunding } from "../../../src/engine/backup/backupRotations"
import { operationIndex } from "../../../src/engine/operations/operations"
import { memoryStore } from "../../../src/engine/store/store"
import { reopen } from "../../core/rotation/rotationFlowHarness"
import {
  funding,
  fundingOp,
  OWNER,
  rotationRecord,
  signedRecord,
  TWO_KEY,
  unsentFunding,
  word,
} from "../../__test-helpers__/backupRotation"

const NONE = operationIndex([])
const KEY = resumeKey(signedRecord("signed"), NONE)
const answered = (
  over: Partial<Extract<Parameters<typeof rotationRunTransition>[1], { type: "answered" }>> = {},
) =>
  ({
    type: "answered",
    attemptId: "attempt-1",
    key: KEY,
    resume: { wait: "chunk" },
    rechecked: false,
    at: 100,
    ...over,
  } as const)

describe("rotationRunTransition", () => {
  const idle: RotationRun = { approving: false, rechecking: false, due: false }

  it("marks the user's recheck and step, and nothing else", () => {
    expect(rotationRunTransition(undefined, { type: "recheck" })).toEqual({
      ...idle,
      rechecking: true,
    })
    const stepping = rotationRunTransition(undefined, { type: "step", on: true })
    expect(stepping).toEqual({ ...idle, approving: true })
    expect(rotationRunTransition(stepping, { type: "step", on: false })).toEqual(idle)
  })

  it("keeps the answer with the attempt and key it was for, stamped when it read the chain", () => {
    expect(rotationRunTransition(undefined, answered())).toEqual({
      attemptId: "attempt-1",
      key: KEY,
      resume: { wait: "chunk" },
      approving: false,
      rechecking: false,
      due: false,
      checkedAt: 100,
    })
  })

  it("keeps the last full read through an answer that could not read the chain, for the same attempt only", () => {
    const read = rotationRunTransition(undefined, answered())
    const unread = { wait: "unverifiable" } as const
    expect(rotationRunTransition(read, answered({ resume: unread, at: 200 })).checkedAt).toBe(100)
    const failed = rotationRunTransition(
      read,
      answered({ resume: { error: new Error("rpc") }, at: 200 }),
    )
    expect(failed.checkedAt).toBe(100)
    const next = rotationRunTransition(
      read,
      answered({ attemptId: "attempt-2", resume: unread, at: 200 }),
    )
    expect(next).not.toHaveProperty("checkedAt")
  })

  it("ends the recheck only with an answer from a resume that began after it", () => {
    const rechecking = rotationRunTransition(undefined, { type: "recheck" })
    const earlier = rotationRunTransition(rechecking, answered())
    expect(earlier).toMatchObject({ rechecking: true, resume: { wait: "chunk" } })
    expect(rotationRunTransition(earlier, answered({ rechecked: true })).rechecking).toBe(false)
  })

  it("keeps the last answer when the record moved under the resume, and still ends its recheck", () => {
    const shown = rotationRunTransition({ ...idle, rechecking: true }, answered())
    const { resume: _resume, ...moved } = answered({ rechecked: true })
    expect(rotationRunTransition(shown, moved)).toEqual({ ...shown, rechecking: false })
  })

  it("keeps the step's mark through an answer", () => {
    const stepping = rotationRunTransition(undefined, { type: "step", on: true })
    expect(rotationRunTransition(stepping, answered()).approving).toBe(true)
  })

  it("owes a resume after a step that failed, until the next answer", () => {
    const stepping = rotationRunTransition(rotationRunTransition(undefined, answered()), {
      type: "step",
      on: true,
    })
    const failed = rotationRunTransition(stepping, { type: "step", on: false, failed: true })
    expect(failed).toMatchObject({ approving: false, due: true, resume: { wait: "chunk" } })
    expect(rotationRunTransition(failed, { type: "step", on: false }).due).toBe(true)
    expect(rotationRunTransition(failed, answered()).due).toBe(false)
    const { resume: _resume, ...moved } = answered()
    expect(rotationRunTransition(failed, moved).due).toBe(false)
  })
})

describe("resumeKey", () => {
  it("changes whenever a funding's state does, as its Operation joins it", () => {
    const f = funding()
    const at = (fundings: BackupFunding[], ops = NONE) =>
      resumeKey(signedRecord("funded", { fundings }), ops)
    const keys = [
      at([f], operationIndex([fundingOp(f, "sent")])),
      at([unsentFunding()]),
      at([{ ...f, outcome: "mined" }]),
      at([{ ...f, outcome: "swept" }]),
      at([{ ...f, outcome: "reverted" }]),
      at([{ ...f, outcome: "dead" }]),
    ]
    expect(new Set(keys).size).toBe(keys.length)
    expect(at([f], operationIndex([fundingOp(f, "local")]))).toBe(keys[0])
    // A failed Operation that holds the hash ends nothing until the flow saves the chain's word.
    expect(at([f], operationIndex([fundingOp(f, "failed", { cause: "dropped" })]))).toBe(keys[0])
    expect(at([f], operationIndex([fundingOp(f, "failed")]))).toBe(keys[0])
  })
})

describe("rotationRuns", () => {
  it("keys each run by the lowercased owner", () => {
    const runs = rotationRuns()
    runs.apply(OWNER, { type: "recheck" })
    runs.apply(OWNER.toUpperCase(), { type: "step", on: true })
    expect([...runs.view.get()]).toEqual([
      [OWNER.toLowerCase(), { approving: true, rechecking: true, due: false }],
    ])
  })
})

describe("rotationDrives", () => {
  const identity = (address: string | undefined) =>
    memoryStore({ value: address === undefined ? null : { address } })

  it("drives the records past their add that the account owns, by lowercased owner", async () => {
    const rotations = reopen(new Map())
    await rotations.put(signedRecord("signed"))
    await rotations.put(rotationRecord({ owner: word(3) }))
    const runs = rotationRuns()
    const ops = memoryStore(NONE)
    const drives = rotationDrives(ownedRotations(rotations, identity(TWO_KEY)), runs.view, ops)
    expect([...drives.get().keys()]).toEqual([OWNER.toLowerCase()])
    for (const other of [word(99), undefined])
      expect(
        rotationDrives(ownedRotations(rotations, identity(other)), runs.view, ops).get().size,
      ).toBe(0)
  })

  it("drives nothing while the records fail to read", () => {
    const failed = memoryStore({ records: [signedRecord("signed")], loaded: true, failed: true })
    const owned = ownedRotations({ view: failed }, identity(TWO_KEY))
    expect(owned.get()).toEqual([])
  })

  it("shows an answer while it is for the record as it stands, and its read while the attempt is", async () => {
    const rotations = reopen(new Map())
    await rotations.put(signedRecord("signed"))
    const runs = rotationRuns()
    const ops = memoryStore(NONE)
    const drives = rotationDrives(ownedRotations(rotations, identity(TWO_KEY)), runs.view, ops)
    const drive = () => drives.get().get(OWNER.toLowerCase())
    runs.apply(OWNER, answered())
    expect(drive()).toMatchObject({ resume: { wait: "chunk" }, checkedAt: 100 })
    await rotations.put(signedRecord("published"))
    expect(drive()).not.toHaveProperty("resume")
    expect(drive()?.checkedAt).toBe(100)
    // The funding's Operation moving it to another state is a change to the record as it stands.
    const funded = signedRecord("published", { fundings: [unsentFunding()] })
    await rotations.put(funded)
    runs.apply(OWNER, answered({ key: resumeKey(funded, NONE) }))
    expect(drive()).toHaveProperty("resume")
    ops.set(operationIndex([fundingOp(unsentFunding(), "sent")]))
    expect(drive()).not.toHaveProperty("resume")
    await rotations.put(signedRecord("published", { attemptId: "attempt-2" }))
    expect(drive()).not.toHaveProperty("checkedAt")
  })
})

describe("ownsRotation", () => {
  const record = signedRecord("signed")

  it("owns the one-key account the change was built over and the two-key account, in any case", () => {
    expect(ownsRotation(record, word(10).toUpperCase())).toBe(true)
    expect(ownsRotation(record, TWO_KEY)).toBe(true)
  })

  it("owns no other account, and none while the address is unknown", () => {
    expect(ownsRotation(record, word(99))).toBe(false)
    expect(ownsRotation(record, undefined)).toBe(false)
    expect(ownsRotation(rotationRecord(), word(10))).toBe(false)
  })
})

const drive = (over: Partial<RotationDrive>, attention?: "move" | "route"): RotationDrive => ({
  record: attention ? signedRecord("attention", { attention }) : signedRecord("signed"),
  approving: false,
  ...over,
})
const drives = (...list: RotationDrive[]) => new Map(list.map((d, i) => [String(i), d]))

describe("awaitsApproval", () => {
  it("waits on a tap for a chunk's send, a declined prompt, or a paused move", () => {
    expect(awaitsApproval(drive({ resume: { wait: "approval" } }))).toBe(true)
    expect(awaitsApproval(drive({ resume: { wait: "declined" } }))).toBe(true)
    expect(awaitsApproval(drive({}, "move"))).toBe(true)
  })

  it("waits on no tap while the chain answers next", () => {
    expect(awaitsApproval(drive({ resume: { wait: "chunk" } }))).toBe(false)
    expect(awaitsApproval(drive({}))).toBe(false)
  })

  it("shows no waiting approval while the user's step runs", () => {
    expect(approvalWaiting(drives(drive({ resume: { wait: "approval" } })))).toBe(true)
    expect(approvalWaiting(drives(drive({ resume: { wait: "approval" }, approving: true })))).toBe(
      false,
    )
  })
})

describe("the Task's cadence", () => {
  it("resumes a record with no answer for its key, or whose recheck waits", () => {
    expect(rotationsDue(drives(drive({})))).toBe(true)
    expect(rotationsDue(drives(drive({ resume: { wait: "approval" }, rechecking: true })))).toBe(
      true,
    )
    expect(rotationsDue(drives(drive({ resume: { wait: "approval" }, due: true })))).toBe(true)
  })

  it("polls a step waiting on the chain, a watched sweep, a park the chain lifts, and a failed resume", () => {
    expect(rotationPolls(drive({ resume: { wait: "chunk" } }))).toBe(true)
    expect(rotationPolls(drive({ resume: { wait: "funding", watch: true } }))).toBe(true)
    expect(rotationPolls(drive({ resume: {} }, "route"))).toBe(true)
    expect(rotationPolls(drive({ resume: { error: new Error("rpc") } }))).toBe(true)
  })

  it("polls nothing while every record waits on a tap, or on the first passkey", () => {
    const first = new WalletError("account.firstPasskeyRequired")
    expect(firstPasskeyRequired(first)).toBe(true)
    const waiting = drives(
      drive({ resume: { wait: "funding" } }),
      drive({ resume: { wait: "approval" } }),
      drive({ resume: { wait: "declined" } }),
      drive({ resume: { error: first } }),
    )
    expect(rotationsDue(waiting)).toBe(false)
  })

  it("polls at 5 s while a polled answer is a block or two away, and at 15 s otherwise", () => {
    const soon = drive({ resume: { wait: "chunk", soon: true } })
    expect(rotationPollMs(drives(drive({ resume: { wait: "chunk" } }), soon))).toBe(
      RESUME_POLL_SOON_MS,
    )
    expect(rotationPollMs(drives(drive({ resume: { wait: "chunk" } })))).toBe(RESUME_POLL_MS)
    // A tap-bound answer marked soon is not polled, so it sets no pace.
    expect(rotationPollMs(drives(drive({ resume: { wait: "approval", soon: true } })))).toBe(
      RESUME_POLL_MS,
    )
  })
})
