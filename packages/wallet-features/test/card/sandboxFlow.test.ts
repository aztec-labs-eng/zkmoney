import { describe, expect, it, vi } from "vitest"
import type { SimulatorClient } from "@obsidion/card/simulator"
import { runSandbox } from "../../src/flows/card/sandboxFlow"
import { amountToBase } from "../../src/card/amount"

const fakeSim = () => {
  const calls: string[] = []
  const sim = {
    authorize: vi.fn(async () => (calls.push("authorize"), { txnId: "t1" })),
    settle: vi.fn(async () => void calls.push("settle")),
    refund: vi.fn(async () => void calls.push("refund")),
    reverse: vi.fn(async () => void calls.push("reverse")),
    attach: vi.fn(async () => void calls.push("attach")),
  }
  return { sim: sim as unknown as SimulatorClient, calls }
}

describe("sandbox panel", () => {
  it("sends each action to the one simulator route of its kind", async () => {
    const { sim, calls } = fakeSim()
    await runSandbox(sim, { kind: "authorize", cardId: "c", cents: 100 })
    await runSandbox(sim, { kind: "settle", txnId: "t" })
    await runSandbox(sim, { kind: "refund", cardId: "c", cents: 5 })
    await runSandbox(sim, { kind: "reverse", txnId: "t" })
    await runSandbox(sim, { kind: "attach" })
    expect(calls).toEqual(["authorize", "settle", "refund", "reverse", "attach"])
  })

  it("refuses to run in a build with no simulator", async () => {
    await expect(runSandbox(undefined, { kind: "attach" })).rejects.toMatchObject({
      code: "card.notConfigured",
    })
  })
})

describe("amounts typed by the user", () => {
  it("reads whole base units and refuses anything that is not a positive amount", () => {
    expect(amountToBase("12.5", 6)).toBe(12_500_000n)
    expect(amountToBase("0", 6)).toBeUndefined()
    expect(amountToBase("-1", 6)).toBeUndefined()
    expect(amountToBase("1e3", 6)).toBeUndefined()
    expect(amountToBase("", 6)).toBeUndefined()
    expect(amountToBase("1.1234567", 6)).toBeUndefined()
  })
})
