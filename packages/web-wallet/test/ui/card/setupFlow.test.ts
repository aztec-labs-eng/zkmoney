// @vitest-environment node
import { describe, expect, it, vi } from "vitest"
import type { CardClient } from "@obsidion/card"
import { setUpCard } from "../../../src/ui/card/setupFlow"
import { cardErrorText } from "../../../src/ui/card/errorText"
import copy from "../../../src/ui/card/CardScreen.copy"

function fakeClient(calls: string[]) {
  const vault = { txHash: "0xaa" }
  return {
    nextVaultIndex: vi.fn(async () => {
      calls.push("index")
      return 0
    }),
    createAndFundVault: vi.fn(async (_index: number, units: bigint) => {
      calls.push(`create ${units}`)
      return vault
    }),
    issue: vi.fn(async () => {
      calls.push("issue")
      return { cardId: "c1", status: "issuing" }
    }),
    waitForActiveCard: vi.fn(async () => {
      calls.push("wait")
    }),
    addCard: vi.fn(async () => {
      calls.push("add")
    }),
    register: vi.fn(async (_v: unknown, retain: boolean) => {
      calls.push(`register ${retain}`)
    }),
  } as unknown as CardClient
}

describe("card setup", () => {
  it("runs create, issue, wait, add and register in order, and reports each step", async () => {
    const calls: string[] = []
    const steps: (string | undefined)[] = []
    const ok = await setUpCard(
      fakeClient(calls),
      { units: 500n, retainKeys: true },
      { onStep: (s) => steps.push(s) },
    )
    expect(ok).toBe(true)
    expect(calls).toEqual(["index", "create 500", "issue", "wait", "add", "register true"])
    expect(steps).toEqual(["vault", "issue", "add", "register", undefined])
  })

  it("stops at the first failed step and leaves the later steps unrun", async () => {
    const calls: string[] = []
    const client = fakeClient(calls)
    ;(client.issue as unknown as ReturnType<typeof vi.fn>).mockRejectedValueOnce(new Error("no"))
    await expect(
      setUpCard(client, { units: 1n, retainKeys: false }, { onStep: () => {} }),
    ).rejects.toThrow("no")
    expect(calls).not.toContain("add")
    expect(calls).not.toContain("register false")
  })
})

describe("card error text", () => {
  it("shows plain words for a stub, a refusal and anything else", () => {
    expect(cardErrorText({ code: "not_available" })).toBe(copy.errors.notAvailable)
    expect(cardErrorText({ code: "not_available_funds" })).toBe(copy.errors.notEnough)
    expect(cardErrorText({ code: "restricted" })).toBe(copy.errors.restricted)
    expect(cardErrorText(new Error("boom"))).toBe(copy.errors.generic)
  })
})
