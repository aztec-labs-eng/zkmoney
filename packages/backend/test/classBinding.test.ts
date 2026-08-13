import { describe, expect, it, vi } from "vitest"
import { confirmClassBinding } from "../src/classBinding.js"

const ADDRESS = { toString: () => `0x${"2".repeat(64)}` }
const CLASS = `0x${"5".repeat(64)}`
const OTHER = `0x${"6".repeat(64)}`
const HASH = `0x${"4".repeat(64)}`

const silent = { log: vi.fn(), warn: vi.fn(), error: vi.fn() }
const noSleep = () => Promise.resolve()

/** Answers a queued sequence, so a test can model a node that lags then catches up. */
function node(answers: Array<string | undefined | Error>) {
  const queue = [...answers]
  return {
    calls: 0,
    async getNodeContractClassId() {
      this.calls++
      const answer = queue.length > 1 ? queue.shift() : queue[0]
      if (answer instanceof Error) throw answer
      return answer
    },
  }
}

describe("confirmClassBinding", () => {
  it("keeps the class id when the node confirms it", async () => {
    const source = node([CLASS])
    const code = await confirmClassBinding("sponsorFPC", ADDRESS, { classId: CLASS, artifactHash: HASH }, source, {
      log: silent,
      sleep: noSleep,
    })
    expect(code).toEqual({ classId: CLASS, artifactHash: HASH })
    expect(source.calls).toBe(1)
  })

  it("withholds the class id when the node reports a different one, and does not retry", async () => {
    const source = node([OTHER])
    const code = await confirmClassBinding("sponsorFPC", ADDRESS, { classId: CLASS, artifactHash: HASH }, source, {
      log: silent,
      sleep: noSleep,
    })
    // The artifact hash survives as audit evidence; the class id does not, so no profile can be
    // composed from this record.
    expect(code).toEqual({ artifactHash: HASH })
    // The node knows the address and disagrees — retrying cannot change that.
    expect(source.calls).toBe(1)
  })

  it("retries while the node has not yet seen the instance, then confirms", async () => {
    const source = node([undefined, undefined, CLASS])
    const code = await confirmClassBinding("obsidionFPC", ADDRESS, { classId: CLASS, artifactHash: HASH }, source, {
      log: silent,
      sleep: noSleep,
    })
    expect(code.classId).toBe(CLASS)
    expect(source.calls).toBe(3)
  })

  it("withholds the class id when the node never sees the instance", async () => {
    const source = node([undefined])
    const code = await confirmClassBinding("passwordFPC", ADDRESS, { classId: CLASS, artifactHash: HASH }, source, {
      log: silent,
      sleep: noSleep,
      attempts: 3,
    })
    expect(code).toEqual({ artifactHash: HASH })
    expect(source.calls).toBe(3)
  })

  it("treats a failing node lookup as unconfirmed rather than as a match", async () => {
    const source = node([new Error("node unreachable")])
    const code = await confirmClassBinding("claimFpc", ADDRESS, { classId: CLASS, artifactHash: HASH }, source, {
      log: silent,
      sleep: noSleep,
      attempts: 2,
    })
    expect(code).toEqual({ artifactHash: HASH })
  })

  it("passes through code that carries no class id, without asking the node", async () => {
    const source = node([CLASS])
    const code = await confirmClassBinding("adminAccount", ADDRESS, { artifactHash: HASH }, source, {
      log: silent,
      sleep: noSleep,
    })
    expect(code).toEqual({ artifactHash: HASH })
    expect(source.calls).toBe(0)
  })
})
