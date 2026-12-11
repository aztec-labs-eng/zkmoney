import { WalletError } from "@obsidion/core/errors"
import {
  type CardGatewayClient,
  type CardSummary,
  type CardView,
  createClock,
} from "@obsidion/front-core/headless"
import { cardAuthKey, fromBase64Url, toBase64Url, verifyCardChallenge } from "@obsidion/sdk/card"
import { describe, expect, it } from "vitest"
import { openCardFlow } from "../../../src/flows/card/cardFlow"

const MSK = 42n

/**
 * An in-memory User Gateway with the behaviour of zkmoney-card's: a session needs the card auth key's signature of a
 * fresh challenge, and a lock or a replace changes the card. front-core's client test checks the real client's wire.
 */
function fakeGateway(application: string | undefined) {
  const publicKey = cardAuthKey(MSK).publicKey
  let challenge = new Uint8Array(32).fill(9)
  let session = false
  let card: CardView | null = null
  const client = {
    get hasSession() {
      return session
    },
    async challenge() {
      challenge = challenge.map((b) => (b + 1) % 256)
      return toBase64Url(challenge)
    },
    async openSession(_account: string, given: string, signature: string) {
      if (!verifyCardChallenge(publicKey, fromBase64Url(given), fromBase64Url(signature))) {
        throw new WalletError("card.refused", "/card/session", { data: { status: "401" } })
      }
      session = true
    },
    async applicationStatus() {
      if (application === undefined) throw new WalletError("card.refused", "/card/applications")
      return { status: application }
    },
    async summary(): Promise<CardSummary> {
      return { card, delayed: false, keysLoaded: true, owedCents: "0", history: [] }
    },
    async transactions() {
      return [{ id: "t1", spend: { status: "pending", amount: 1250, merchantName: "CAFE" } }]
    },
    async issue() {
      card = {
        cardId: "c1",
        status: "issued",
        last4: "4242",
        providerCardId: "p1",
        vault: null,
        locked: false,
        liftable: true,
      }
      return card
    },
    async lock() {
      if (card) card = { ...card, locked: true }
      return { locked: true }
    },
    async unlock() {
      if (card) card = { ...card, locked: false }
      return { locked: false }
    },
    async replace() {
      card = card && { ...card, cardId: "c2", last4: "1111" }
      return card
    },
  }
  return client as unknown as CardGatewayClient
}

async function settle(flow: ReturnType<typeof openCardFlow>) {
  for (let i = 0; i < 50 && (flow.state.get().busy || flow.state.get().phase === undefined); i++) {
    await new Promise((resolve) => setTimeout(resolve, 5))
  }
}

describe("openCardFlow", () => {
  it("signs in with the account's card auth key and resumes at the first unfinished step", async () => {
    const flow = openCardFlow({
      client: fakeGateway("approved"),
      secretKey: async () => ({ toBigInt: () => MSK }),
      oxideAccount: "0xab",
      clock: { now: Date.now, seconds: createClock(100, Date.now) },
    })
    const ended = new AbortController()
    flow.start(ended.signal)
    await settle(flow)
    expect(flow.state.get()).toMatchObject({ phase: "issue", failure: undefined })
    flow.act("issue")
    await settle(flow)
    expect(flow.state.get()).toMatchObject({
      phase: "vault",
      pending: [{ id: "t1", cents: 1250n, merchant: "CAFE" }],
    })
    flow.act("lock")
    await settle(flow)
    expect(flow.state.get().summary?.card?.locked).toBe(true)
    ended.abort()
  })

  it("shows the apply step before any application", async () => {
    const flow = openCardFlow({
      client: fakeGateway(undefined),
      secretKey: async () => ({ toBigInt: () => MSK }),
      oxideAccount: "0xab",
      clock: { now: Date.now, seconds: createClock(100, Date.now) },
    })
    const ended = new AbortController()
    flow.start(ended.signal)
    await settle(flow)
    expect(flow.state.get().phase).toBe("apply")
    ended.abort()
  })

  it("fails with account.locked while zk.money is locked, and a wrong key gets no session", async () => {
    const locked = openCardFlow({
      client: fakeGateway("approved"),
      secretKey: async () => undefined,
      oxideAccount: "0xab",
      clock: { now: Date.now, seconds: createClock(100, Date.now) },
    })
    const ended = new AbortController()
    locked.start(ended.signal)
    for (let i = 0; i < 50 && locked.state.get().failure === undefined; i++)
      await new Promise((r) => setTimeout(r, 5))
    expect(locked.state.get().failure).toMatchObject({ code: "account.locked" })
    const wrong = openCardFlow({
      client: fakeGateway("approved"),
      secretKey: async () => ({ toBigInt: () => 7n }),
      oxideAccount: "0xab",
      clock: { now: Date.now, seconds: createClock(100, Date.now) },
    })
    wrong.start(ended.signal)
    for (let i = 0; i < 50 && wrong.state.get().failure === undefined; i++)
      await new Promise((r) => setTimeout(r, 5))
    expect(wrong.state.get().failure).toMatchObject({ code: "card.refused" })
    ended.abort()
  })
})
