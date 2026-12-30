import { batch, memoryStore } from "@obsidion/front-core/headless"
import { describe, expect, it } from "vitest"
import type { Bridged } from "../src/app/storeBridge"
import { storeBridge } from "../src/app/storeBridge"
import type { LinkClaim, OperationView, PaymentRun } from "../src/protocol"

const op = (operationId: string, state: OperationView["state"]): OperationView => ({
  operationId,
  flow: "send",
  state,
  startedAt: 1,
})
const records = (...ops: OperationView[]) => ({ records: ops, loaded: true, failed: false })
const RUN: PaymentRun = {
  kind: "send",
  flow: "send",
  amount: "1",
  tag: "ana",
  startedAt: 1,
  step: "proving",
  since: 2,
}

function session() {
  const operations = memoryStore(records(op("a", "local")))
  const paymentRun = memoryStore<PaymentRun | undefined>(undefined)
  const bridged: Bridged = {
    stores: {
      operations: operations.readonly,
      paymentRun: paymentRun.readonly,
      activity: memoryStore({ items: [], complete: true }).readonly,
      notifications: memoryStore({ items: [], requests: [] }).readonly,
      contacts: memoryStore({ all: [], l1Wallets: [], recent: [], complete: true }).readonly,
      chats: memoryStore({ byTag: {}, nonContact: [], complete: true }).readonly,
      deposits: memoryStore({ records: [], loaded: true, failed: false }).readonly,
      savings: memoryStore({ shown: false, complete: true, lines: [] }).readonly,
      invest: memoryStore({
        open: false,
        available: false,
        complete: true,
        failed: false,
        lines: [],
      }).readonly,
      investDeposit: memoryStore(undefined).readonly,
      fasterOffer: memoryStore({ loading: false }).readonly,
      requestLink: memoryStore(undefined).readonly,
      keyAdd: memoryStore({ screen: "loading" as const }).readonly,
      splitForm: memoryStore(undefined).readonly,
      splitPage: memoryStore(undefined).readonly,
      payWays: memoryStore({
        loaded: true,
        ways: [],
        full: false,
        publishing: false,
        apps: [],
        defaultApp: "paypal",
        countries: [],
      }).readonly,
    },
    actions: {
      send: async () => ({ txHash: "0x1" }),
      createPaylink: async () => ({ txHash: "0x2", url: "https://wallet.test/link#a" }),
      claimPaylink: async () => ({ txHash: "0x3" }),
      cancelPaylink: async () => ({ txHash: "0x5" }),
      withdraw: async () => ({ txHash: "0x4" }),
      investWithdraw: async () => ({ txHash: "0x7" }),
      moveSavings: async () => ({ txHash: "0x6" }),
    },
  }
  return { operations, paymentRun, bridged }
}

/** Lets the bridge's microtask post what it queued. */
const settle = () => new Promise((resolve) => setTimeout(resolve))

describe("storeBridge", () => {
  it("posts a Store's value on subscribe and after each change, until unsubscribed", async () => {
    const { operations, bridged } = session()
    const posted: unknown[] = []
    const bridge = storeBridge(
      () => bridged,
      (values) => posted.push(JSON.parse(values)),
    )
    bridge.subscribe({ id: "o", store: "operations" })
    await settle()
    operations.set(records(op("a", "sent")))
    await settle()
    bridge.unsubscribe({ id: "o" })
    operations.set(records())
    await settle()
    expect(posted).toEqual([{ o: records(op("a", "local")) }, { o: records(op("a", "sent")) }])
  })

  it("posts an equal value once, and again to a new subscription", async () => {
    const { paymentRun, bridged } = session()
    const posted: unknown[] = []
    const bridge = storeBridge(
      () => bridged,
      (values) => posted.push(JSON.parse(values)),
    )
    paymentRun.set(RUN)
    bridge.subscribe({ id: "p", store: "paymentRun" })
    await settle()
    paymentRun.set({ ...RUN })
    await settle()
    bridge.subscribe({ id: "p", store: "paymentRun" })
    await settle()
    expect(posted).toEqual([{ p: RUN }, { p: RUN }])
  })

  it("posts the changes of one batch as one message, and an empty Store as null", async () => {
    const { operations, paymentRun, bridged } = session()
    const posted: unknown[] = []
    const bridge = storeBridge(
      () => bridged,
      (values) => posted.push(JSON.parse(values)),
    )
    bridge.subscribe({ id: "o", store: "operations" })
    bridge.subscribe({ id: "p", store: "paymentRun" })
    await settle()
    batch(() => {
      operations.set(records(op("a", "settled")))
      paymentRun.set(RUN)
    })
    await settle()
    paymentRun.set(undefined)
    await settle()
    expect(posted).toEqual([
      { o: records(op("a", "local")), p: null },
      { o: records(op("a", "settled")), p: RUN },
      { p: null },
    ])
  })

  it("refuses a Store it does not list, and any Store with no account", () => {
    const { bridged } = session()
    const refused = { code: "invariant" }
    expect(() =>
      storeBridge(
        () => bridged,
        () => {},
      ).subscribe({ id: "x", store: "auth" }),
    ).toThrow(expect.objectContaining(refused))
    expect(() =>
      storeBridge(
        () => undefined,
        () => {},
      ).subscribe({ id: "o", store: "operations" }),
    ).toThrow(expect.objectContaining(refused))
  })

  it("serves the page's own Store with no account, beside the Session's once one signs in", async () => {
    const { bridged } = session()
    const claim: LinkClaim = { id: "l1", reading: true, status: "unclaimed", signedIn: false }
    let current: Bridged | undefined
    const posted: unknown[] = []
    const bridge = storeBridge(
      () => current,
      (values) => posted.push(JSON.parse(values)),
      { linkClaim: memoryStore<LinkClaim | undefined>(claim).readonly },
    )
    bridge.subscribe({ id: "l", store: "linkClaim" })
    await settle()
    current = bridged
    bridge.subscribe({ id: "o", store: "operations" })
    await settle()
    expect(posted).toEqual([{ l: claim }, { o: records(op("a", "local")) }])
  })

  it("finds an action by name, and nothing for a name the Session does not list", async () => {
    const { bridged } = session()
    const bridge = storeBridge(
      () => bridged,
      () => {},
    )
    await expect(bridge.action("send")?.({} as never)).resolves.toEqual({ txHash: "0x1" })
    expect(bridge.action("toString")).toBeUndefined()
  })
})
