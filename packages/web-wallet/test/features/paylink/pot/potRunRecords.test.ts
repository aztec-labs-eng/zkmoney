/** A run or push this device sends is remembered by its hash, so a member's receive can say what it was. */
import { describe, expect, it, vi } from "vitest"
import { PaylinkService, type PotMemberSignature, type PotProposal } from "@obsidion/sdk"

const POT = "0x" + "9b".repeat(32)
vi.mock("../../../../src/features/paylink/potRoster", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../../../src/features/paylink/potRoster")>()),
  paylinkEscrowAddress: async () => ({ toString: () => POT }),
}))
vi.mock("../../../../src/features/onboarding/claimSponsorship", () => ({
  claimSponsorContext: async () => ({ subscribe: false }),
  noteSubscribed: () => {},
}))
vi.mock("../../../../src/features/fees/fpcRefuel", () => ({ maybeRefuelFpc: () => {} }))
vi.mock("@obsidion/sdk", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@obsidion/sdk")>()),
  decodePaylinkInline: () => ({
    paylinkType: "paylinkSplit",
    name: "Ski trip",
    members: ["0x01", "0x02"],
    signerPubkeys: [{}, {}],
  }),
}))

const { notePotRuns, potActivityStore, runPotProposal, sendPotPayouts } = await import(
  "../../../../src/features/paylink/splitLink"
)
const deps = { account: { getAddress: () => "0x01" } } as never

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

describe("a tapped run", () => {
  it("records the run and each payout push after it under the run's reason", async () => {
    vi.spyOn(PaylinkService.prototype, "splitSaves").mockReturnValue(false)
    vi.spyOn(PaylinkService.prototype, "executeSponsoredPotProposal").mockResolvedValue({
      txHash: "0xD4",
      creditTxHashes: [],
      followUps: Promise.resolve({ txHashes: ["0xE5", "0xF6"] }),
    } as never)
    const result = await runPotProposal(
      deps,
      "frag-run",
      { action: "close" } as PotProposal,
      [] as PotMemberSignature[],
    )
    await result.followUps
    const store = potActivityStore()
    await vi.waitFor(() => expect(store.reasonFor("0xf6")).toBe("payout"))
    expect(store.reasonFor("0xd4")).toBe("payout")
    expect(store.reasonFor("0xe5")).toBe("payout")
    expect(PaylinkService.prototype.executeSponsoredPotProposal).toHaveBeenCalledWith(
      expect.anything(),
      expect.anything(),
      expect.anything(),
      expect.anything(),
      expect.objectContaining({ origin: "tap" }),
    )
  })

  it("records the pushes a payout tap sends under the reason it was given", async () => {
    vi.spyOn(PaylinkService.prototype, "splitSaves").mockReturnValue(false)
    vi.spyOn(PaylinkService.prototype, "pushSplitCredits").mockResolvedValue(["0x17", "0x28"])
    await sendPotPayouts(deps, "frag-push", { afterRefundDate: true, reason: "refund" })
    const store = potActivityStore()
    expect(store.reasonFor("0x17")).toBe("refund")
    expect(store.reasonFor("0x28")).toBe("refund")
  })
})
