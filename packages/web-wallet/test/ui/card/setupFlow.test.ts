// @vitest-environment node
import { describe, expect, it, vi } from "vitest"
import type { CardClient } from "@obsidion/card"
import { setUpCard, setupUnfinished } from "../../../src/ui/card/setupFlow"
import { cardErrorText } from "../../../src/ui/card/errorText"
import copy from "../../../src/ui/card/CardScreen.copy"

type Fake = {
  cards?: { cardId: string; status: string; vault: string }[]
  existing?: boolean
  added?: boolean
  failIssue?: boolean
}

function fakeClient(calls: string[], f: Fake = {}) {
  const vault = { txHash: "0xaa", address: "0xv" }
  return {
    cards: vi.fn(async () => f.cards ?? []),
    openVaultAt: vi.fn(async () => vault),
    nextVaultIndex: vi.fn(async () => 0),
    existingVault: vi.fn(async () => (f.existing ? vault : undefined)),
    vaults: { creationTxHash: vi.fn(async () => "0xfound") },
    createAndFundVault: vi.fn(async (_index: number, units: bigint) => {
      calls.push(`create ${units}`)
      return vault
    }),
    issue: vi.fn(async (_v: unknown, txHash: string) => {
      if (f.failIssue) throw new Error("no")
      calls.push(`issue ${txHash}`)
      return { cardId: "c1", status: "issuing" }
    }),
    waitForActiveCard: vi.fn(async () => {
      calls.push("wait")
    }),
    cardAdded: vi.fn(async () => f.added ?? false),
    addCard: vi.fn(async () => {
      calls.push("add")
    }),
    register: vi.fn(async (_v: unknown, retain: boolean) => {
      calls.push(`register ${retain}`)
    }),
  } as unknown as CardClient
}

const input = { units: 500n, retainKeys: true }
const active = [{ cardId: "c9", status: "active", vault: "0xv" }]

describe("card setup", () => {
  it("runs create, issue, wait, add and register in order, and reports each step", async () => {
    const calls: string[] = []
    const steps: (string | undefined)[] = []
    const ok = await setUpCard(fakeClient(calls), input, { onStep: (s) => steps.push(s) })
    expect(ok).toBe(true)
    expect(calls).toEqual(["create 500", "issue 0xaa", "wait", "add", "register true"])
    expect(steps).toEqual(["vault", "issue", "add", "register", undefined])
  })

  it("stops at the first failed step and leaves the later steps unrun", async () => {
    const calls: string[] = []
    await expect(
      setUpCard(fakeClient(calls, { failIssue: true }), input, { onStep: () => {} }),
    ).rejects.toThrow("no")
    expect(calls).toEqual(["create 500"])
  })

  it("resumes with an existing Vault: it funds nothing and issues with the Vault's own creation hash", async () => {
    const calls: string[] = []
    await setUpCard(fakeClient(calls, { existing: true }), input, { onStep: () => {} })
    expect(calls).toEqual(["issue 0xfound", "wait", "add", "register true"])
  })

  it("resumes with an issued card: it goes on to add and register", async () => {
    const calls: string[] = []
    await setUpCard(fakeClient(calls, { cards: active }), input, { onStep: () => {} })
    expect(calls).toEqual(["wait", "add", "register true"])
  })

  it("skips the add when the card is already on the Vault", async () => {
    const calls: string[] = []
    await setUpCard(fakeClient(calls, { cards: active, added: true }), input, { onStep: () => {} })
    expect(calls).toEqual(["wait", "register true"])
  })

  it("ignores a cancelled card and starts a new Vault", async () => {
    const calls: string[] = []
    const cards = [{ cardId: "c0", status: "cancelled", vault: "0xold" }]
    await setUpCard(fakeClient(calls, { cards }), input, { onStep: () => {} })
    expect(calls[0]).toBe("create 500")
  })
})

describe("setup unfinished", () => {
  it("is true while the card is issuing or not yet on its Vault", async () => {
    const issuing = [{ cardId: "c", status: "issuing", vault: "0xv" }]
    expect(await setupUnfinished(fakeClient([], { cards: issuing }))).toBe(true)
    expect(await setupUnfinished(fakeClient([], { cards: active }))).toBe(true)
  })

  it("is false with no card, or a card on its Vault", async () => {
    expect(await setupUnfinished(fakeClient([], {}))).toBe(false)
    expect(await setupUnfinished(fakeClient([], { cards: active, added: true }))).toBe(false)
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
