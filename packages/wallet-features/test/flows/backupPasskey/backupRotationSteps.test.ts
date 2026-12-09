// @vitest-environment node
/**
 * The record's turn, which the Task's resumes and the user's steps share: a step waits for the
 * resume in flight, which never prompts, a recheck ends with the resume that answers it, and a
 * resume the Task drops mid-send is not sent again.
 */
import { DAI } from "../../../../front-core/test/core/rotation/rotationFlowHarness"
import type { BackupRotationRecord, MovePreauth } from "@obsidion/front-core/headless"
import { afterEach, expect, it, vi } from "vitest"
import { fakeClock, flush } from "../../../../front-core/test/engine/taskTable"
import { harness, VERIFIED } from "../../../../front-core/test/core/rotation/rotationFlowHarness"
import {
  funding,
  OWNER,
  signedRecord,
  TWO_KEY,
  word,
} from "../../../../front-core/test/__test-helpers__/backupRotation"
import type { BackupFlowDeps } from "../../../src/flows/backupPasskey/backupFlowDeps"
import { rotationWork } from "./rotationWork"

fakeClock()
const ends: (() => void)[] = []
afterEach(() => ends.splice(0).forEach((end) => end()))

/** Past the re-root, its funding swept, nothing moved: the first chunk waits on the user's tap. */
const REROOTED = signedRecord("rerooted", { fundings: [funding({ outcome: "swept" })] })
/** The same move, its first chunk covered by the pay's approval: a resume sends it with no prompt. */
const COVER: MovePreauth = {
  funding: "attempt-1",
  batches: [{ intents: [word(0x31), word(0x32)], witness: "0x5a" }],
  sends: [{ token: "tok", amount: (2n * DAI).toString(), nonce: word(0x41), batch: 0 }],
}

const stays = new AbortController().signal

/** A promise and the call that settles it. */
function gate() {
  let open!: () => void
  const opened = new Promise<void>((resolve) => (open = resolve))
  return { opened, open }
}

async function under(record: BackupRotationRecord) {
  const h = harness()
  const deps: BackupFlowDeps = {
    ...h.deps,
    prepare: vi.fn(),
    fundable: vi.fn(),
    strandedDeposit: vi.fn(),
  }
  await h.store.put(record)
  const w = rotationWork(h.store, deps, { address: TWO_KEY })
  ends.push(w.end)
  const send = vi.mocked(deps.move.send)
  return {
    ...h,
    ...w,
    deps,
    send,
    resumes: () => vi.mocked(deps.verify).mock.calls.length,
    at: () => w.drive(OWNER),
    /** Holds the next resume or step at its first read until the gate opens. */
    holdCheck() {
      const held = gate()
      vi.mocked(deps.verify).mockImplementationOnce(async () => {
        await held.opened
        return VERIFIED
      })
      return held.open
    },
    /** The first chunk of the latest run, as it reads now. */
    chunk: async () => h.joined((await h.store.get(OWNER))!.move!.runs.at(-1)!.chunks[0]!),
  }
}

it("keeps a recheck shown until a resume that began after it answers", async () => {
  const r = await under(REROOTED)
  await flush()
  expect(r.at()?.resume).toEqual({ wait: "approval" })
  const open = r.holdCheck()
  r.work.check(OWNER)
  await flush()
  expect(r.at()).toMatchObject({ rechecking: true, resume: { wait: "approval" } })
  open()
  await flush()
  expect(r.at()).not.toHaveProperty("rechecking")
  expect(r.at()?.resume).toEqual({ wait: "approval" })
})

it("runs the user's Approve after the resume in flight, which answers without a prompt", async () => {
  const r = await under(REROOTED)
  const open = r.holdCheck()
  await flush()
  const approved = r.work.approve(OWNER, stays)
  await flush()
  expect(r.at()?.approving).toBe(false)
  const sending = gate()
  const live = r.send.getMockImplementation()!
  r.send.mockImplementationOnce(async (...args: Parameters<typeof live>) => {
    await sending.opened
    return live(...args)
  })
  open()
  await flush()
  // The resume's answer: a chunk only the tap sends. The step holds the turn and sends it.
  expect(r.at()).toMatchObject({ approving: true, resume: { wait: "approval" } })
  expect(r.send).toHaveBeenCalledTimes(1)
  sending.open()
  await expect(approved).resolves.toMatchObject({ wait: "chunk" })
  expect(r.at()).toMatchObject({ approving: false, resume: { wait: "chunk" } })
  expect(r.send).toHaveBeenCalledTimes(1)
})

it("resumes the record with no prompt after a step that failed", async () => {
  const r = await under(REROOTED)
  await flush()
  const down = new Error("node down")
  r.send.mockImplementationOnce(r.failing(down))
  const asked = r.resumes()
  await expect(r.work.approve(OWNER, stays)).rejects.toBe(down)
  await flush()
  // The step's check, then the resume it woke.
  expect(r.resumes()).toBe(asked + 2)
  expect(r.send).toHaveBeenCalledTimes(1)
  expect(r.at()).toMatchObject({ approving: false, resume: { wait: "approval" } })
})

it("asks for no passkey once the tapping screen closed before its turn", async () => {
  const r = await under(REROOTED)
  const open = r.holdCheck()
  await flush()
  const screen = new AbortController()
  const approved = r.work.approve(OWNER, screen.signal)
  screen.abort()
  await expect(approved).rejects.toMatchObject({ code: "aborted" })
  open()
  await flush()
  expect(r.send).not.toHaveBeenCalled()
  expect(r.at()).toMatchObject({ approving: false, resume: { wait: "approval" } })
})

it.each([
  ["before its hash", true],
  ["after its hash", false],
])(
  "sends a covered chunk once when the wallet leaves mid-send %s, and the Task resumes the record",
  async (_label, early) => {
    const r = await under({ ...REROOTED, preauth: COVER })
    const sending = gate()
    r.send.mockImplementationOnce(
      r.asSend(async (_t, _a, onTxHash) => {
        if (early) await sending.opened
        const hash = word(0x100 + ++r.world.hashes)
        await onTxHash(hash, { expiresAtMs: 5000 })
        await sending.opened
      }),
    )
    await flush()
    expect(r.send).toHaveBeenCalledTimes(1)
    // The Runtime drops the run when the wallet leaves, and runs the Task again once it is back.
    r.wallet.lose()
    await flush()
    r.wallet.ready({})
    await flush()
    sending.open()
    await flush()
    expect(r.resumes()).toBe(2)
    expect(r.flow).toHaveBeenCalledTimes(2)
    expect(r.send).toHaveBeenCalledTimes(1)
    expect(await r.chunk()).toMatchObject({ state: "submitted", txHash: word(0x101) })
    expect(r.at()?.resume).toEqual({ wait: "chunk" })
  },
)
