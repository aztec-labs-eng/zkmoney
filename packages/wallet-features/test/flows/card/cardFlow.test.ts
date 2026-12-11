import { describe, expect, it } from "vitest"
import { WalletError } from "@obsidion/core/errors"
import type { CardSummary } from "@obsidion/front-core/headless"
import { openCardFlow } from "../../../src/flows/card/cardFlow"
import { selectCardView } from "../../../src/card/cardSelectors"

const row = (over: Partial<CardSummary["state"]["cards"][number]> = {}) => ({
  id: "1",
  status: "active",
  userLocked: false,
  systemLocked: false,
  providerStatus: null,
  last4: "4242",
  expiry: null,
  issuedAt: null,
  replacesCardId: null,
  providerCardId: "card_1",
  ...over,
})
const summary = (cards = [row()], over: Partial<CardSummary> = {}): CardSummary => ({
  state: { cards, vault: null, txns: [], pending: [] },
  live: cards.find((c) => c.status !== "cancelled"),
  vault: undefined,
  available: 500n,
  cardCredit: 0n,
  pending: 0n,
  ...over,
})

function fakeClient(over: Record<string, unknown> = {}) {
  const calls: string[] = []
  const c = {
    signIn: async () => void calls.push("call:signIn"),
    card: async () => summary(),
    lock: async () => void calls.push("call:lock"),
    unlock: async () => void calls.push("call:unlock"),
    fund: async (n: bigint) => void calls.push(`call:deposit:${n}`),
    withdrawFast: async () => void calls.push("call:withdraw"),
    details: async () => ({ pan: "4111", cvc: "123" }),
    replace: async () => row({ id: "2" }),
    setCaps: async () => undefined,
    ...over,
  }
  return { c, calls }
}

describe("card flow", () => {
  it("signs in once and reads the card after each command", async () => {
    const { c, calls } = fakeClient()
    let loads = 0
    const flow = openCardFlow({ load: async () => (loads++, c) })
    await flow.load()
    await flow.lock()
    await flow.fund(100n)
    expect(loads).toBe(1)
    expect(calls).toEqual(["call:signIn", "call:lock", "call:deposit:100"])
    const after = flow.state.get()
    expect(after.phase === "ready" && after.summary.available).toBe(500n)
  })

  it("keeps the code of a failure and the last summary, and signs in again after a failed sign-in", async () => {
    let attempt = 0
    const { c } = fakeClient({
      signIn: async () => {
        if (attempt++ === 0) throw new WalletError("card.signInFailed", "401")
      },
    })
    const flow = openCardFlow({ load: async () => c })
    await flow.load()
    expect(flow.state.get()).toMatchObject({
      phase: "failed",
      failure: { code: "card.signInFailed" },
    })
    await flow.load()
    expect(flow.state.get().phase).toBe("ready")
  })

  it("shows the card details until they are hidden", async () => {
    const { c } = fakeClient()
    const flow = openCardFlow({ load: async () => c })
    await flow.showDetails()
    expect(flow.state.get()).toMatchObject({ phase: "ready", details: { pan: "4111" } })
    flow.hideDetails()
    expect(flow.state.get()).not.toHaveProperty("details", { pan: "4111", cvc: "123" })
  })
})

describe("card view", () => {
  it("shows delayed for an approved application without a card, and locked for any lock", () => {
    expect(selectCardView(summary([row({ providerCardId: null })])).stage).toBe("delayed")
    expect(selectCardView(summary([row({ userLocked: true })])).stage).toBe("locked")
    expect(selectCardView(summary([])).stage).toBe("none")
    expect(selectCardView(summary()).stage).toBe("active")
  })

  it("lists cancelled cards as history", () => {
    const v = selectCardView(summary([row({ id: "1", status: "cancelled" }), row({ id: "2" })]))
    expect(v.history).toEqual([{ id: "1", status: "cancelled", last4: "4242" }])
  })
})
