import {
  passThroughScreener,
  createMoveStore,
  createOperations,
  createPaylinks,
  createWithdrawals,
  memoryBackend,
  memoryStore,
  openDatabase,
  type OperationEvent,
  type OperationRecord,
  type PaylinkRecord,
  type RecordSet,
  type OnNetwork,
  type WithdrawalRecord,
} from "@obsidion/front-core/headless"
import { afterEach, describe, expect, it, vi } from "vitest"
import { bridgedSession, FEE_READ_MS, type BridgedDeps } from "../src/app/bridged"
import { feeCap } from "./support/feeCap"

const record = (over: Partial<OperationRecord>) =>
  ({ operationId: "a", flow: "send", state: "sent", startedAt: 1, ...over } as OperationRecord)

const sessionOf = (records: OperationRecord[] = []) => {
  const view = memoryStore<RecordSet<OperationRecord>>({ records, loaded: true, failed: false })
  return { operations: { view: view.readonly } } as never
}

const bridgedWith = (over: Partial<BridgedDeps> = {}, records?: OperationRecord[]) =>
  bridgedSession(sessionOf(records), {
    prepare: async () => {},
    feesTooHigh: feeCap(false),
    tag: "ada",
    networkId: "1",
    screener: passThroughScreener,
    decimals: 18,
    book: { upsertL1WalletContact: async () => ({} as never) },
    madeLink: () => undefined,
    payout: { arrival: async () => undefined, coins: async () => [], etherfi: async () => false },
    investLine: () => undefined,
    ...over,
  })

it("bridges the Session's user Operations without their flows' payloads", () => {
  const { stores } = bridgedWith({}, [
    record({ txHash: "0x1", summary: "$1 to @ana", payload: { secret: 1 } } as never),
    record({ operationId: "b", flow: "refuel", background: true }),
  ])
  expect(stores.operations.get()).toEqual({
    records: [{ operationId: "a", flow: "send", state: "sent", startedAt: 1, txHash: "0x1" }],
    loaded: true,
    failed: false,
  })
})

it("names a cancel by its link's amount, and refuses an id the activity lists no made link by", async () => {
  const link = { id: "link", amountAtomic: 5n * 10n ** 18n, paylink: "https://wallet.test/link#a" }
  const { cancelPaylink } = bridgedWith({
    madeLink: (id) => (id === "0xl1" ? (link as PaylinkRecord) : undefined),
  }).payments
  expect(cancelPaylink.about?.({ id: "0xl1" })).toEqual({ amount: "5" })
  await expect(cancelPaylink.run({ id: "0xother" }, () => {})).rejects.toMatchObject({
    code: "invariant",
  })
})

it("names a Savings move by the figure its review showed, its direction and its vault", () => {
  const { moveSavings } = bridgedWith().payments
  expect(moveSavings.about?.({ direction: "out", amount: "21" })).toEqual({
    amount: "21",
    move: "out",
  })
  expect(moveSavings.about?.({ direction: "out", holding: "steak", amount: "21" })).toEqual({
    amount: "21",
    move: "out",
    vault: "steak",
  })
})

it("refuses a withdrawal with a malformed proverTip before touching the session", async () => {
  const { withdraw } = bridgedWith().payments
  await expect(
    withdraw.run(
      {
        amount: "10.00",
        address: "0x8ba1f109551bD432803012645Ac136ddd64DBA72",
        proverTip: "-5",
      },
      () => {},
    ),
  ).rejects.toMatchObject({ code: "invariant" })
})

afterEach(() => vi.useRealTimers())

describe("a payment while network fees are high", () => {
  it("refuses it before its TEE signer and passkey while fees are above the ClaimFPC's cap", async () => {
    const prepare = vi.fn(() => Promise.resolve())
    const made = bridgedWith({ feesTooHigh: feeCap(true), prepare })
    await expect(made.prepare()).rejects.toMatchObject({ code: "sponsorship.feesTooHigh" })
    expect(prepare).not.toHaveBeenCalled()
  })

  it("reads the fees again rather than trusting the last minute's read", async () => {
    const fees = feeCap(false, true)
    expect(await fees.read()).toBe(false)
    await expect(bridgedWith({ feesTooHigh: fees }).prepare()).rejects.toMatchObject({
      code: "sponsorship.feesTooHigh",
    })
  })

  it.each([
    { fees: "are below the cap", read: false },
    { fees: "fail to read", read: new Error("node unreachable") },
  ])("readies the payment when fees $fees", async ({ read }) => {
    const prepare = vi.fn(() => Promise.resolve("signer"))
    await expect(bridgedWith({ feesTooHigh: feeCap(read), prepare }).prepare()).resolves.toBe(
      "signer",
    )
    expect(prepare).toHaveBeenCalledOnce()
  })

  it("leaves a payment to the node when the fee read does not answer", async () => {
    vi.useFakeTimers()
    const made = bridgedWith({
      feesTooHigh: feeCap("unanswered"),
      prepare: () => Promise.resolve("signer"),
    })
    const readied = expect(made.prepare()).resolves.toBe("signer")
    await vi.advanceTimersByTimeAsync(FEE_READ_MS)
    await readied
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
    const moves = createMoveStore(db)
    const { lastPayment } = bridgedSession({ operations, paylinks, withdrawals, moves } as never, {
      prepare: async () => {},
      feesTooHigh: feeCap(false),
      tag: "ada",
      networkId: "1",
      screener: passThroughScreener,
      decimals: 18,
      book: { upsertL1WalletContact: async () => ({} as never) },
      madeLink: () => undefined,
      payout: { arrival: async () => undefined, coins: async () => [], etherfi: async () => false },
      investLine: () => undefined,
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
    /** A $25 withdrawal to `RECIPIENT` begun at `at`, with `gas` in it, then moved by `events`. */
    const withdrawWith = (gas: string | undefined, at: number, ...events: OperationEvent[]) =>
      withdrawing(
        {
          amount: "25",
          tokenSymbol: "DAI",
          ...(gas && {
            stablecoinPayout: { output: "DAI", minOut: "0", nonce: "0x1", daiForGas: gas },
          }),
        },
        at,
        ...events,
      )
    /** A withdrawal of 0.05 WETH from Invest to `RECIPIENT`, unwrapped to ETH on release. */
    const withdrawEth = (at: number, ...events: OperationEvent[]) =>
      withdrawing(
        {
          amount: "0.05",
          tokenSymbol: "WETH",
          executorUnwrap: { executor: `0x${"ee".repeat(20)}`, nonce: "0x1" },
        },
        at,
        ...events,
      )
    const withdrawing = async (
      over: Partial<WithdrawalRecord>,
      at: number,
      ...events: OperationEvent[]
    ) => {
      const operationId = `withdraw-${at}`
      await operations.begin({ operationId, flow: "withdraw", summary: "to Ethereum" }, at)
      await withdrawals.create({
        localId: operationId,
        operationId,
        networkId: "1",
        recipient: RECIPIENT,
        phase: "submitting",
        startTime: at,
        ...over,
      } as OnNetwork<WithdrawalRecord>)
      for (const event of events) await operations.apply(operationId, event)
    }
    /** A $25 withdrawal to `RECIPIENT` begun at `at`, then moved by `events`. */
    const withdraw = (at: number, ...events: OperationEvent[]) =>
      withdrawWith(undefined, at, ...events)
    /** A move of 20 shares out of Savings, quoted to land $20.75, begun at `at` and sent. */
    const moveOut = async (at: number) => {
      const id = `move-${at}`
      await operations.begin({ operationId: id, flow: "savings", summary: "$21 to Main" }, at)
      const quote = { conversionOut: units(2075n) / 100n, expectedOut: units(21n) }
      const built = { id, holdingId: "sky", direction: "out", amount: units(20n), quote }
      await moves.apply(id, { type: "built", record: built as never })
      await withdrawals.create({ localId: id, operationId: id, networkId: "1" } as never)
      for (const event of [PROVED, SENT]) await operations.apply(id, event)
    }
    return {
      ...{ operations, paylinks, send, pays, withdraw, withdrawWith, withdrawEth, moveOut },
      lastPayment: () => lastPayment(PAGE),
    }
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

  it("pins a restored request's Try again to the account it paid, should its @tag change hands", async () => {
    const earlier = account()
    await earlier.pays("r1", 1_000, PROVED)
    expect(await earlier.lastPayment()).toMatchObject({ requestId: "r1", requesterPin: "0xb0b" })
    await earlier.send(3_000, PROVED)
    const plain = await earlier.lastPayment()
    expect(plain).toMatchObject({ startedAt: 3_000 })
    expect(plain).not.toHaveProperty("requesterPin")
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

  it("rebuilds an Invest withdrawal as one, so its Try again never pays its ETH figure in dollars", async () => {
    const earlier = account()
    await earlier.withdrawEth(1_000, PROVED, SENT)
    const paid = await earlier.lastPayment()
    expect(paid).toMatchObject({
      kind: "investWithdraw",
      flow: "withdraw",
      amount: "0.05",
      address: RECIPIENT,
    })
    expect(paid).not.toHaveProperty("gas")
  })

  it.each([
    ["with the part of it that lands as ETH", `5${"0".repeat(18)}`, { gas: `5${"0".repeat(18)}` }],
    ["with no ETH in it", "0", {}],
  ])("rebuilds a withdrawal %s", async (_, daiForGas, gas) => {
    const earlier = account()
    await earlier.withdrawWith(daiForGas, 1_000, PROVED, SENT)
    const paid = await earlier.lastPayment()
    expect(paid).toMatchObject({ kind: "withdraw", amount: "25", ...gas })
    expect("gas" in paid!).toBe("gas" in gas)
  })

  it("rebuilds a Savings move with what it gave the wallet, its direction and its vault", async () => {
    const earlier = account()
    await earlier.moveOut(1_000)
    expect(await earlier.lastPayment()).toEqual({
      kind: "moveSavings",
      flow: "savings",
      amount: "20.75",
      move: "out",
      vault: "sky",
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

  it("rebuilds a cancel from the payout it records", async () => {
    const earlier = account()
    await earlier.operations.begin(
      { operationId: "Refund-1", flow: "paylink-reclaim", summary: "$5 paylink" },
      1_000,
    )
    await earlier.operations.apply("Refund-1", {
      type: "transfer",
      transfer: {
        kind: "paylink-refund",
        payload: {
          networkId: "1",
          token: TOKEN,
          amountAtomic: units(5n).toString(),
          flavor: "direct",
          linkId: "link",
        },
      },
    })
    await earlier.operations.apply("Refund-1", PROVED)
    await earlier.operations.apply("Refund-1", SENT)
    expect(await earlier.lastPayment()).toEqual({
      kind: "cancelPaylink",
      flow: "paylink-reclaim",
      amount: "5",
      startedAt: 1_000,
      step: "sending",
      since: 2_000,
      restored: true,
    })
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
