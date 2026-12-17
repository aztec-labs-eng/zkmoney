import { describe, expect, it, vi } from "vitest"
import { ALICE, ME, event, harness } from "./transferEventsHarness"

describe("transferEvents outgoing contact adoption", () => {
  it.each<[string, boolean, string | undefined, string[]]>([
    [
      "promotes an autoAdded recipient without recipientTag or registry read",
      true,
      undefined,
      [ALICE],
    ],
    ["skips registry and contact writes when already approved", false, "alice", []],
  ])("%s", async (_, contactAutoAdded, recipientTag, expectedApproved) => {
    const resolve = vi.fn(async () => ({ l2Address: ALICE }))
    const h = harness({
      contactTag: "alice",
      contactAutoAdded,
      resolve,
      events: [event({ from: ME, to: ALICE, recipientTag })],
    })
    expect((await h.pass()).complete).toBe(true)
    expect(resolve).not.toHaveBeenCalled()
    expect(h.approved).toEqual(expectedApproved)
    expect(h.registered).toEqual([])
  })

  it("records the send and advances the cursor even when approveL2 fails", async () => {
    const h = harness({
      contactTag: "alice",
      contactAutoAdded: true,
      approveThrows: () => true,
      events: [event({ from: ME, to: ALICE, recipientTag: undefined })],
    })
    expect((await h.pass()).complete).toBe(true)
    expect(h.adds).toEqual([expect.objectContaining({ action: "send", to: ALICE })])
    expect(await h.cursor()).toBe(100)
  })

  it("approves a sender the wallet added when they pay the user", async () => {
    const resolve = vi.fn(async () => ({ l2Address: ALICE }))
    const h = harness({
      contactTag: "alice",
      contactAutoAdded: true,
      resolve,
      events: [event({ from: ALICE, senderTag: "alice" })],
    })
    expect((await h.pass()).complete).toBe(true)
    expect(resolve).not.toHaveBeenCalled()
    expect(h.approved).toEqual([ALICE])
    expect(h.adds[0]).toMatchObject({ from: "alice" })
  })
})
