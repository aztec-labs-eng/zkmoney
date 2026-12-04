// @vitest-environment node
/**
 * The saved rotations' Task: it resumes the records the account owns once their services are
 * ready, polls a record only while its answer waits on the chain, at 5 s or 15 s whether the page
 * shows or not, backs off 15 s after a failed resume, and runs at once for a write from elsewhere or
 * from its own run.
 */
import { WalletError } from "@obsidion/core/errors"
import { recordMoved, type BackupRotationRecord } from "@obsidion/front-core/headless"
import { afterEach, expect, it, vi } from "vitest"
import { fakeClock, flush } from "../../../../front-core/test/engine/taskTable"
import {
  harness,
  VERIFIED,
  type World,
} from "../../../../front-core/test/core/rotation/rotationFlowHarness"
import {
  funding,
  OWNER,
  PLAN,
  signedRecord,
  storedRotation,
  TWO_KEY,
  word,
} from "../../../../front-core/test/__test-helpers__/backupRotation"
import type { BackupFlowDeps } from "../../../src/flows/backupPasskey/backupFlowDeps"
import { rotationWork } from "./rotationWork"

fakeClock()
const ends: (() => void)[] = []
afterEach(() => ends.splice(0).forEach((end) => end()))

/** Funded, its funding mined, the sweep not seen yet: the chain answers next, polled at 15 s. */
const FUNDED = signedRecord("funded", { fundings: [funding({ outcome: "mined" })] })
/** A sweep one block above the settled one: it settles within a block or two, polled at 5 s. */
const UNSETTLED = { index: "3", blockNumber: 101, blockHash: word(0xa1), credited: 1400n }
/** The same sweep, settled: a resume re-roots and waits on the first chunk's tap. */
const SETTLED = { ...UNSETTLED, blockNumber: 90, blockHash: word(0x90) }
/** The sweep as `swept` saved it, settled: the next step is the re-root. */
const SAVED = { index: "3", blockNumber: 90, blockHash: word(0x90), credited: "1400" }

/** The Task over the harness's world, `records` saved before it starts. */
async function under(
  records: BackupRotationRecord[],
  { world = {}, built = true }: { world?: Partial<World>; built?: boolean } = {},
) {
  const h = harness(world)
  const deps: BackupFlowDeps = {
    ...h.deps,
    prepare: vi.fn(),
    fundable: vi.fn(),
    strandedDeposit: vi.fn(),
  }
  for (const record of records) await h.store.put(record)
  const w = rotationWork(h.store, deps, { address: TWO_KEY, built })
  ends.push(w.end)
  return {
    ...h,
    ...w,
    deps,
    /** The resumes so far: each begins with the record's check. */
    resumes: () => vi.mocked(deps.verify).mock.calls.length,
    at: () => w.drive(OWNER),
  }
}

it("resumes the records the account owns once its services are ready, stamped with the page clock", async () => {
  const another = signedRecord("funded", {
    owner: word(7),
    plan: { ...PLAN, address: word(8) },
    rotation: storedRotation({ builtOver: { ...storedRotation().builtOver, l2Address: word(9) } }),
  })
  const r = await under([FUNDED, another], { built: false })
  await vi.advanceTimersByTimeAsync(60_000)
  expect(r.resumes()).toBe(0)
  expect(r.at()).not.toHaveProperty("resume")
  r.build()
  await flush()
  expect(r.resumes()).toBe(1)
  expect(r.at()).toMatchObject({ resume: { wait: "sweep" }, checkedAt: Date.now() })
  expect(r.work.drives.get().has(word(7))).toBe(false)
})

it("polls an answer the chain gives at 15 s, and at 5 s while the sweep it saw settles, whether shown or hidden", async () => {
  for (const [world, every] of [
    [{}, 15_000],
    [{ sweep: UNSETTLED }, 5_000],
  ] as const) {
    const r = await under([FUNDED], { world })
    await flush()
    const steps: Array<[string, () => void, number, number]> = [
      ["just before the poll", () => {}, every - 1, 1],
      ["the poll", () => {}, 1, 2],
      ["hidden", r.runs.hide, every, 3],
      ["hidden, again", () => {}, every, 4],
    ]
    for (const [label, act, ms, resumes] of steps) {
      act()
      await vi.advanceTimersByTimeAsync(ms)
      expect(r.resumes(), `${every}: ${label}`).toBe(resumes)
    }
    r.end()
  }
})

it("polls nothing while the record waits on the user's tap, and resumes at once when a write moves it on", async () => {
  const r = await under([signedRecord("published")])
  await flush()
  expect(r.at()?.resume).toEqual({ wait: "funding" })
  const asked = r.resumes()
  await vi.advanceTimersByTimeAsync(120_000)
  expect(r.resumes()).toBe(asked)
  await r.store.put(FUNDED)
  await flush()
  expect(r.resumes()).toBe(asked + 1)
  expect(r.at()?.resume).toEqual({ wait: "sweep" })
})

it("runs at once for a write from elsewhere while it waits on its cadence", async () => {
  const r = await under([FUNDED])
  await flush()
  await vi.advanceTimersByTimeAsync(1_000)
  expect(r.resumes()).toBe(1)
  // Parked for its route: the resume that lifts the park writes again, and is resumed in turn.
  await r.store.put({ ...FUNDED, attention: "route", phase: "attention", suspended: "funded" })
  await flush()
  expect(r.resumes()).toBeGreaterThan(1)
  expect((await r.store.get(OWNER))?.phase).toBe("funded")
  expect(r.at()?.resume).toEqual({ wait: "sweep" })
})

it("refuses a tap over a record that is gone as a record that moved, which the store already shows", async () => {
  const r = await under([])
  const refused: unknown = await r.work
    .approve(OWNER, new AbortController().signal)
    .catch((err: unknown) => err)
  expect(recordMoved(refused)).toBe(true)
})

it("hides the answer of a run that moved its record on, and the next run answers the record as it stands", async () => {
  const r = await under([FUNDED], { world: { sweep: SETTLED } })
  let open!: () => void
  const opened = new Promise<void>((resolve) => (open = resolve))
  vi.mocked(r.deps.verify)
    .mockImplementationOnce(async () => VERIFIED)
    .mockImplementationOnce(async () => {
      await opened
      return VERIFIED
    })
  await flush()
  expect((await r.store.get(OWNER))?.phase).toBe("rerooted")
  expect(r.resumes()).toBe(2)
  expect(r.at()).not.toHaveProperty("resume")
  open()
  await flush()
  expect(r.at()?.resume).toEqual({ wait: "approval", watch: true })
})

it("stops polling a record the first passkey alone can move on", async () => {
  const r = await under([
    signedRecord("installed", { sweep: SAVED, installed: { blockHash: word(0x41) } }),
  ])
  vi.mocked(r.deps.reroot).mockRejectedValue(new WalletError("account.firstPasskeyRequired"))
  await flush()
  expect(r.at()?.resume?.error).toBeInstanceOf(WalletError)
  const asked = r.resumes()
  await vi.advanceTimersByTimeAsync(120_000)
  expect(r.resumes()).toBe(asked)
  expect(r.deps.reroot).toHaveBeenCalledTimes(1)
})

it("backs off 15 s after a resume that failed, and builds the flow's dependencies again", async () => {
  const r = await under([FUNDED])
  r.flow.mockRejectedValueOnce(new Error("rpc down"))
  await flush()
  expect(r.at()?.resume?.error).toBeInstanceOf(Error)
  await vi.advanceTimersByTimeAsync(14_999)
  expect(r.flow).toHaveBeenCalledTimes(1)
  expect(r.resumes()).toBe(0)
  await vi.advanceTimersByTimeAsync(1)
  expect(r.flow).toHaveBeenCalledTimes(2)
  expect(r.at()?.resume).toEqual({ wait: "sweep" })
})
