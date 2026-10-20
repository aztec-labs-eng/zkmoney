/** A run or push this device sends is remembered by its hash, so a member's receive can say what it was. */
import { describe, expect, it, vi } from "vitest"

const POT = "0x" + "9b".repeat(32)
vi.mock("../src/features/paylink/potRoster", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../src/features/paylink/potRoster")>()),
  paylinkEscrowAddress: async () => ({ toString: () => POT }),
}))

const { notePotRuns, potActivityStore } = await import("../src/features/paylink/splitLink")

describe("notePotRuns", () => {
  it("records what each tx paid out as, and nothing for a run that pays nothing", async () => {
    const params = { name: "Ski trip" } as Parameters<typeof notePotRuns>[1]
    await notePotRuns("frag", params, ["0xA1", "0xB2"], "refund")
    await notePotRuns("frag", params, ["0xC3"], undefined)
    const store = potActivityStore()
    expect(store.reasonFor("0xa1")).toBe("refund")
    expect(store.reasonFor("0xB2")).toBe("refund")
    expect(store.reasonFor("0xc3")).toBeUndefined()
    expect(store.getByKey("run:0xa1")).toMatchObject({
      potAddress: POT,
      potName: "Ski trip",
      fragment: "frag",
    })
  })
})
