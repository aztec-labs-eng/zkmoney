import { AztecAddress } from "@aztec-labs/aztec.js/addresses"
import { Fr } from "@aztec-labs/aztec.js/fields"
import { describe, expect, it } from "vitest"
import { EXIT_DELAY_SECONDS, EXIT_DONE, EXIT_OPEN, exitNullifier, exitPayoutAt, exitProgress } from "../src/exit.js"

const vault = new AztecAddress(new Fr(77n))
const secret = new Fr(12345n)

/** A node whose nullifier tree holds the given exit nullifiers. */
async function nodeWith(marks: [bigint, number][]) {
  const siloed = await exitNullifier(vault, secret)
  const set = new Set((await Promise.all(marks.map(([k, i]) => siloed(k, i)))).map((f) => f.toString()))
  return { getNullifierMembershipWitness: async (_b: "latest", n: Fr) => (set.has(n.toString()) ? {} : undefined) }
}

describe("exit index from the chain", () => {
  it("starts at 0 when no exit exists", async () => {
    expect(await exitProgress(await nodeWith([]), vault, secret)).toEqual({ kind: "none", nextIndex: 0 })
  })

  it("reports the open exit, which blocks a new request", async () => {
    const node = await nodeWith([[EXIT_OPEN, 0]])
    expect(await exitProgress(node, vault, secret)).toEqual({ kind: "open", openIndex: 0 })
  })

  it("uses the next index once the previous exit is done", async () => {
    const node = await nodeWith([[EXIT_OPEN, 0], [EXIT_DONE, 0]])
    expect(await exitProgress(node, vault, secret)).toEqual({ kind: "none", nextIndex: 1 })
  })

  it("counts every open nullifier, and checks the last one's done mark", async () => {
    const done = await nodeWith([[EXIT_OPEN, 0], [EXIT_DONE, 0], [EXIT_OPEN, 1], [EXIT_DONE, 1], [EXIT_OPEN, 2]])
    expect(await exitProgress(done, vault, secret)).toEqual({ kind: "open", openIndex: 2 })
    const all = await nodeWith([[EXIT_OPEN, 0], [EXIT_DONE, 0], [EXIT_OPEN, 1], [EXIT_DONE, 1]])
    expect(await exitProgress(all, vault, secret)).toEqual({ kind: "none", nextIndex: 2 })
  })

  it("keys the nullifiers by Vault and secret", async () => {
    const a = await (await exitNullifier(vault, secret))(EXIT_OPEN, 0)
    const b = await (await exitNullifier(new AztecAddress(new Fr(78n)), secret))(EXIT_OPEN, 0)
    const c = await (await exitNullifier(vault, new Fr(1n)))(EXIT_OPEN, 0)
    expect(a.equals(b)).toBe(false)
    expect(a.equals(c)).toBe(false)
  })

  it("pays out 42 days after the recorded time", () => {
    expect(EXIT_DELAY_SECONDS).toBe(42n * 86400n)
    expect(exitPayoutAt(1000n)).toBe(1000n + 42n * 86400n)
  })
})
