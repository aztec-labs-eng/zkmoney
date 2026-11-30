import {
  passThroughScreener,
  createOperations,
  createPaylinks,
  createWithdrawals,
  memoryBackend,
  memoryStore,
  openDatabase,
  type OperationEvent,
  type OperationRecord,
  type RecordSet,
  type OnNetwork,
  type WithdrawalRecord,
} from "@obsidion/front-core/headless"
import { describe, expect, it } from "vitest"
import { bridgedSession } from "../src/app/bridged"

it("bridges the Session's user Operations without their flows' payloads", () => {
  const record = (over: Partial<OperationRecord>) =>
    ({ operationId: "a", flow: "send", state: "sent", startedAt: 1, ...over } as OperationRecord)
  const view = memoryStore<RecordSet<OperationRecord>>({
    records: [
      record({ txHash: "0x1", summary: "$1 to @ana", payload: { secret: 1 } } as never),
      record({ operationId: "b", flow: "refuel", background: true }),
    ],
    loaded: true,
    failed: false,
  })
  const session = { operations: { view: view.readonly } } as never
  const { stores } = bridgedSession(session, {
    prepare: async () => {},
    tag: "ada",
    networkId: "1",
    screener: passThroughScreener,
    decimals: 18,
    book: { upsertL1WalletContact: async () => ({} as never) },
  })
  expect(stores.operations.get()).toEqual({
    records: [{ operationId: "a", flow: "send", state: "sent", startedAt: 1, txHash: "0x1" }],
    loaded: true,
    failed: false,
  })
})

describe("the payment an earlier page left", () => {
  /** When this page began. */
  const PAGE = 10_000
  const TOKEN = {
    address: "0x1",
    name: "Dollar",
    symbol: "USD",
    decimals: 18,
    logo: "",
    amount: 0,
    price: 1,
  }
  const units = (dollars: bigint) => dollars * 10n ** 18n
  const PROVED: OperationEvent = { type: "proving", at: 2_000 }
  const SENT: OperationEvent = { type: "sent", txHash: `0x${"11".repeat(32)}` }

  /** An account's Operations and links as an earlier page left them, and this page's read. */
  function account() {
    const db = openDatabase(memoryBackend())
    const operations = createOperations({ db, now: () => PAGE })
    const paylinks = createPaylinks({ db, transfers: { ready: Promise.resolve() } })
    const withdrawals = createWithdrawals({ db, now: () => PAGE })
    const { lastPayment } = bridgedSession({ operations, paylinks, withdrawals } as never, {
      prepare: async () => {},
      tag: "ada",
      networkId: "1",
      screener: passThroughScreener,
      decimals: 18,
      book: { upsertL1WalletContact: async () => ({} as never) },
    })
    /** A $25 send to @bob begun at `at`, paying the request `requestId`, then moved by `events`. */
    const pays = async (requestId: string | undefined, at: number, ...events: OperationEvent[]) => {
      await operations.begin(
        { operationId: `send-${at}`, flow: "send", summary: "$25 to @bob" },
        at,
      )
      await operations.apply(`send-${at}`, {
        type: "transfer",
        transfer: {
          kind: "send",
          payload: {
            networkId: "1",
            token: TOKEN,
            amountAtomic: units(25n).toString(),
            to: "0xb0b",
            toTag: "bob",
            ...(requestId && { requestId }),
          },
        },
      })
      for (const event of events) await operations.apply(`send-${at}`, event)
    }
    /** A $25 send to @bob begun at `at`, then moved by `events`. */
    const send = (at: number, ...events: OperationEvent[]) => pays(undefined, at, ...events)
    /** A $25 withdrawal to `RECIPIENT` begun at `at`, then moved by `events`. */
    const withdraw = async (at: number, ...events: OperationEvent[]) => {
      const operationId = `withdraw-${at}`
      await operations.begin({ operationId, flow: "withdraw", summary: "$25 to Ethereum" }, at)
      await withdrawals.create({
        localId: operationId,
        operationId,
        networkId: "1",
        recipient: RECIPIENT,
        amount: "25",
        tokenSymbol: "DAI",
        phase: "submitting",
        startTime: at,
      } as OnNetwork<WithdrawalRecord>)
      for (const event of events) await operations.apply(operationId, event)
    }
    return { operations, paylinks, send, pays, withdraw, lastPayment: () => lastPayment(PAGE) }
  }
  const RECIPIENT = `0x${"ab".repeat(20)}`
  const SEND = { kind: "send", flow: "send", amount: "25", tag: "bob", startedAt: 1_000 }

  it("rebuilds a sent payment, which the chain decides", async () => {
    const earlier = account()
    await earlier.send(1_000, PROVED, SENT)
    expect(await earlier.lastPayment()).toEqual({
      ...SEND,
      step: "sending",
      since: 2_000,
      restored: true,
    })
  })

  it("rebuilds the contact's request a send paid, so Try again pays it again", async () => {
    const earlier = account()
    await earlier.pays("r1", 1_000, PROVED)
    expect(await earlier.lastPayment()).toMatchObject({
      ...SEND,
      requestId: "r1",
      failure: { code: "tx.interrupted" },
    })
  })

  it("rebuilds a sent withdrawal with the address it pays", async () => {
    const earlier = account()
    await earlier.withdraw(1_000, PROVED, SENT)
    expect(await earlier.lastPayment()).toEqual({
      kind: "withdraw",
      flow: "withdraw",
      amount: "25",
      address: RECIPIENT,
      startedAt: 1_000,
      step: "sending",
      since: 2_000,
      restored: true,
    })
  })

  it("rebuilds one that ended after this page began, which this page has yet to show", async () => {
    const earlier = account()
    await earlier.send(1_000, PROVED, SENT, { type: "settled", at: PAGE + 1 })
    expect(await earlier.lastPayment()).toMatchObject({ ...SEND, step: "sending", restored: true })
  })

  it("fails one the page proved when it ended, since its transaction never went", async () => {
    const earlier = account()
    await earlier.send(1_000, PROVED)
    expect(await earlier.lastPayment()).toEqual({
      ...SEND,
      step: "proving",
      since: 2_000,
      restored: true,
      failure: { code: "tx.interrupted" },
    })
  })

  it.each([
    {
      left: "one that ended before this page",
      events: [PROVED, SENT, { type: "settled", at: 5_000 }],
    },
    { left: "one that never proved, which left the payment's sheet", events: [] },
  ] as { left: string; events: OperationEvent[] }[])(
    "rebuilds no payment from $left",
    async ({ events }) => {
      const earlier = account()
      await earlier.send(1_000, ...events)
      expect(await earlier.lastPayment()).toBeUndefined()
    },
  )

  it("leaves this page's own payment to this page", async () => {
    const earlier = account()
    await earlier.send(PAGE, PROVED, SENT)
    expect(await earlier.lastPayment()).toBeUndefined()
  })

  it("rebuilds a paylink from its link record", async () => {
    const earlier = account()
    const url = "https://wallet.test/link#a"
    await earlier.operations.begin(
      { operationId: "Link-1", flow: "paylink-create", summary: "$5 paylink" },
      1_000,
    )
    await earlier.paylinks.put({
      id: "link",
      timestamp: 1_000,
      operationId: "Link-1",
      amountAtomic: units(5n),
      token: TOKEN,
      flavor: "direct",
      payToEmailSecret: "secret",
      paylink: url,
    })
    await earlier.operations.apply("Link-1", PROVED)
    await earlier.operations.apply("Link-1", SENT)
    expect(await earlier.lastPayment()).toEqual({
      kind: "createPaylink",
      flow: "paylink-create",
      amount: "5",
      url,
      startedAt: 1_000,
      step: "sending",
      since: 2_000,
      restored: true,
    })
  })
})
