/**
 * The move flow over the bridge: the app opens it at a vault, moves it with events and closes it.
 * The flow quotes each figure it settles on, and `moveSend` sends the move its review shows.
 */
import type { HoldingWords } from "@obsidion/config-client"
import { WalletError } from "@obsidion/core/errors"
import {
  createWithdrawals,
  fixed,
  memoryBackend,
  memoryStore,
  openDatabase,
  type HoldingLine,
  type MoveQuote,
  type MoveRecord,
  type Moves,
  type QueryEntry,
  type SavingsLine,
  type SavingsLineFigures,
  type Withdrawals,
} from "@obsidion/front-core"
import { afterEach, describe, expect, it, vi } from "vitest"
import type { OpenedAccount } from "../src/app/engine"
import type { MoveReads } from "../src/app/move"
import { passkeySigner } from "../src/app/signer"
import type { EngineSavings, MoveEntry, MoveFlowState } from "../src/protocol"
import { signedRequests } from "../src/protocol/signing"
import { account, holding, running, SIGN_IN, unanswered } from "./harness"
import { quotesOf } from "./support/withdrawQuotes"

const DAI = 10n ** 18n
/** The relayer's tips on every move, and the withdrawal executor's part of them. */
const FEE = DAI / 4n
const PROTOCOL_FEE = DAI / 20n
const SKY = { id: "fea-sky-v6", held: { portal: `0x${"5d".repeat(20)}` } } as HoldingLine
const LINE = {
  line: SKY,
  price: { assetDecimals: 18 },
  position: null,
  ledger: { basis: 0n, counted: 0, shares: 0n, excluded: [] },
} as unknown as SavingsLineFigures
const SAVINGS: SavingsLine = {
  lines: [LINE],
  hydrated: true,
  linesRead: "ready",
  sharesReadAt: new Map(),
  sharesAnchor: new Map(),
}
const LINES: EngineSavings = {
  available: true,
  hydrated: true,
  decimals: 18,
  lines: [{ id: SKY.id }],
}

/** What one share redeems for, in DAI. */
const SHARE_PRICE = (11n * DAI) / 10n
/** A line the profile no longer lists: a move out empties it first. */
const SPARK = { id: "fea-spark-v5", exitOnly: true, held: { portal: `0x${"5e".repeat(20)}` } }
/** `line` holding 100 shares, worth 110 DAI. */
const priced = (line: object) =>
  ({
    ...LINE,
    line,
    shares: 100n * DAI,
    position: {
      shares: 100n * DAI,
      value: 110n * DAI,
      sharePrice: SHARE_PRICE,
      readAt: 0,
      shareDecimals: 18,
      assetDecimals: 18,
    },
  } as unknown as SavingsLineFigures)
const HELD: SavingsLine = { ...SAVINGS, lines: [priced(SKY), priced(SPARK)] }

/** A move in of `amount` DAI: the tips, `fee`, come out of it, and the rest lands. */
const quoteOf = (amount: bigint, fee = FEE): MoveQuote => ({
  routed: amount - fee,
  relayerTip: fee - PROTOCOL_FEE,
  conversionOut: amount - fee,
  conversionMinOut: amount - fee,
  expectedOut: amount,
  minOut: amount,
  withdrawalFee: PROTOCOL_FEE,
})

/** A move out of `shares`: what they redeem for lands in Main, less the tips, `fee`. */
const outQuoteOf = (shares: bigint, fee = FEE): MoveQuote => {
  const out = (shares * SHARE_PRICE) / DAI
  return {
    routed: out - fee,
    relayerTip: fee - PROTOCOL_FEE,
    conversionOut: out - fee,
    conversionMinOut: out - fee,
    expectedOut: out,
    minOut: out,
    withdrawalFee: PROTOCOL_FEE,
  }
}

const ready = <T>(name: string, value: T): QueryEntry<T> => ({
  ...unanswered<T>(name),
  get: () => ({ status: "ready", value, refreshing: false }),
})

type MoveCommands = Pick<Moves, "add" | "withdraw" | "vaultSwap">

/**
 * The reads of an account with one Sky line, recording each amount a quote is read for, its quotes'
 * tips `fee()`, its moves `commands`, and `over` in place of the rest.
 */
function reads(
  asked: bigint[],
  fee: () => bigint,
  commands: Pick<MoveCommands, "add" | "withdraw">,
  over: Partial<MoveReads>,
): MoveReads {
  const none = () => Promise.reject(new Error("no vault swap"))
  return {
    line: memoryStore(SAVINGS).readonly,
    words: { [SKY.id]: { rateName: "Sky" } as unknown as HoldingWords },
    quote: (_holdingId, direction, amount) => ({
      ...unanswered<MoveQuote>("moveQuote"),
      read: async () => {
        asked.push(amount)
        return (direction === "in" ? quoteOf : outQuoteOf)(amount, fee())
      },
    }),
    vaultSwapQuote: () => unanswered("vaultSwapQuote"),
    vaultSwapTargets: memoryStore(new Map()).readonly,
    txAmountCap: () => ready("txAmountCap", 1_000_000n * DAI),
    portal: `0x${"02".repeat(20)}`,
    commands: fixed<MoveCommands>("moveCommands", { ...commands, vaultSwap: none }),
    ...over,
  }
}

const stops: (() => void)[] = []
afterEach(() => stops.splice(0).forEach((stop) => stop()))

interface Reply {
  ok: boolean
  value?: never
  failure?: { code: string }
}

const RECIPIENT = "0x00000000000000000000000000000000000000aa"
/** An account that withdraws to a fresh address, its withdrawal's burn running `burn`. */
const withdrawable = (burn: OpenedAccount["burnWithdrawal"]): Partial<OpenedAccount> => ({
  readWithdrawFacts: () =>
    Promise.resolve({ l1ChainId: 31337, fresh: true, routes: [], txAmountCap: 1_000_000n * DAI }),
  // The executor the burn pays takes FEE.
  withdrawQuotes: quotesOf({
    executor: () => Promise.resolve({ fee: FEE, beneficiary: undefined }),
  }),
  burnWithdrawal: burn,
})

const MOVE_ID = "move-1"
const BURN = `0x${"b0".repeat(32)}` as const
const MOVED = { id: MOVE_ID } as MoveRecord

/** What a send's burn reaches, as the account's moves run it. */
interface Burning {
  withdrawals: Withdrawals
  /** The app's passkey sheet is up. */
  prompting: ReturnType<typeof memoryStore<boolean>>
}

/** Saves the burn's record of the move `operationId` runs, as front-core's burn sequence seeds it. */
const seed = ({ withdrawals }: Burning, operationId: string) =>
  withdrawals.create({
    localId: MOVE_ID,
    operationId,
    networkId: "sandbox",
    recipient: `0x${"7e".repeat(20)}`,
    recipientProvenance: "saved-recipient",
    amount: "5",
    tokenSymbol: "DAI",
    tokenDecimals: 18,
    phase: "submitting",
    startTime: Date.now(),
  })

/** Saves the burn's hash, as the sequence does once its proof is made. */
const stamp = ({ withdrawals }: Burning) =>
  withdrawals.apply(MOVE_ID, { type: "patch", fields: { phase: "submitting", l2TxHash: BURN } })

/** A step of a burn, which the test takes. */
function step() {
  let take!: () => void
  const taken = new Promise<void>((resolve) => (take = resolve))
  return { taken, take }
}

/**
 * The engine signed in to an account with 10,000 DAI in Main and one Sky line. Its move in runs
 * `add` and its move out `withdraw`, its quotes' tips are `fee()`, `reading` replaces more of its
 * move reads and `over` more of the account.
 */
async function signedIn({
  add = (_burning: Burning): Moves["add"] =>
    () =>
      Promise.reject(new Error("no move in")),
  withdraw = (_burning: Burning): Moves["withdraw"] =>
    () =>
      Promise.reject(new Error("no move out")),
  fee = () => FEE,
  reading = {} as Partial<MoveReads>,
  over = {} as Partial<OpenedAccount>,
} = {}) {
  const asked: bigint[] = []
  const burning: Burning = {
    withdrawals: createWithdrawals({ db: openDatabase(memoryBackend()), now: Date.now }),
    prompting: memoryStore(false),
  }
  const held = account(
    {
      savings: memoryStore(LINES).readonly,
      moves: reads(asked, fee, { add: add(burning), withdraw: withdraw(burning) }, reading),
      withdrawals: burning.withdrawals,
      prompting: burning.prompting.readonly,
      ...over,
    },
    { read: () => Promise.resolve(10_000n * DAI) },
  )
  const page = running(holding(held))
  stops.push(page.stop, () => page.engine.close())
  await page.request("signIn", SIGN_IN)
  const request = async (method: string, params: unknown) =>
    (await page.request(method, JSON.stringify(params))) as Reply
  const move = () => page.states.at(-1)?.account?.savings?.move?.flow
  /** Opens a move, by default in at the Sky line, once its MAX is known. */
  const open = async (entry: MoveEntry = { direction: "in", holdingId: SKY.id }) => {
    const opened = await request("moveOpen", { entry })
    const { flowId } = opened.value as unknown as { flowId: string }
    await vi.waitFor(() => expect(move()?.view.maxAmount).toBeDefined())
    return flowId
  }
  const event = async (flowId: string, event: object) =>
    (await request("moveEvent", { flowId, event })).value as unknown as MoveFlowState
  /** Opens a move of $5, by default in, and brings it to its review once its quote is in. */
  const review = async (entry?: MoveEntry) => {
    const flowId = await open(entry)
    await event(flowId, { type: "terms", accepted: true })
    await event(flowId, { type: "typed", text: "5" })
    await vi.waitFor(() => expect(move()?.view.valid).toBe(true))
    await event(flowId, { type: "go", step: "confirm" })
    return flowId
  }
  /** Opens a withdrawal of 12.5 DAI to a fresh address and brings it to its review. */
  const withdrawal = async () => {
    const opened = await request("withdrawOpen", {
      entry: { recipient: RECIPIENT, atAmount: true },
    })
    const { flowId } = opened.value as unknown as { flowId: string }
    const flow = () => page.states.at(-1)?.account?.withdraw?.flow
    await vi.waitFor(() => expect(flow()?.view.canMax).toBe(true))
    await request("withdrawEvent", { flowId, event: { type: "typed", text: "12.5", side: "from" } })
    await request("withdrawEvent", { flowId, event: { type: "review" } })
    await vi.waitFor(() => expect(flow()?.view.valid).toBe(true))
    return flowId
  }
  return {
    request,
    move,
    open,
    event,
    review,
    withdrawal,
    asked,
    held,
    states: page.states,
    ...burning,
  }
}

describe("the move flow over the bridge", () => {
  it("replies to each event with the flow the state then shows, and quotes the figure typed", async () => {
    const page = await signedIn()
    const flowId = await page.open()
    expect(page.move()).toMatchObject({
      flowId,
      step: "amount",
      view: {
        direction: "in",
        holdingId: SKY.id,
        termsId: SKY.id,
        termsNeeded: true,
        valid: false,
      },
    })
    expect((await page.event(flowId, { type: "terms", accepted: true })).view.termsNeeded).toBe(
      false,
    )
    const typed = await page.event(flowId, { type: "typed", text: "5" })
    expect(typed).toEqual(page.move())
    expect(typed).toMatchObject({ amount: { text: "5", maxed: false }, view: { quoting: true } })

    await vi.waitFor(() => expect(page.move()?.view.quoting).toBe(false))
    // The fee comes on top of a move in: the second quote lands the figure typed.
    expect(page.asked).toEqual([5n * DAI, 5n * DAI + FEE])
    expect(page.move()?.view).toMatchObject({
      quote: {
        valueAtomic: (5n * DAI + FEE).toString(),
        netAtomic: (5n * DAI).toString(),
        feeAtomic: FEE.toString(),
        protocolFeeAtomic: PROTOCOL_FEE.toString(),
      },
      valid: true,
    })
    expect((await page.event(flowId, { type: "go", step: "confirm" })).step).toBe("confirm")
    expect((await page.request("moveClose", { flowId })).value).toBeNull()
    expect(page.move()).toBeUndefined()
    expect((await page.request("moveClose", { flowId })).ok).toBe(true)
  })

  it("raises the revision on each change to the flow, and only then", async () => {
    const page = await signedIn()
    const flowId = await page.open()
    const read = page.move()!.revision
    const typed = async (text: string) =>
      (await page.event(flowId, { type: "typed", text })).revision
    const first = await typed("5")
    const same = await typed("5")
    const other = await typed("6")
    expect({
      first: first - read,
      same: same - first,
      other: other - same,
      posted: page.move()?.revision,
    }).toEqual({ first: 1, same: 0, other: 1, posted: other })
  })

  it("drops the quote still out when the flow closes", async () => {
    const page = await signedIn()
    const flowId = await page.open()
    expect((await page.event(flowId, { type: "typed", text: "5" })).view.quoting).toBe(true)
    await page.request("moveClose", { flowId })
    // Past the 400 ms a typed figure waits before it is quoted.
    await new Promise((resolve) => setTimeout(resolve, 600))
    expect({ asked: page.asked, move: page.move() }).toEqual({ asked: [], move: undefined })
    const late = await page.request("moveEvent", { flowId, event: { type: "max" } })
    expect(late.failure?.code).toBe("invariant")
  })

  it("opens a flow in place of another", async () => {
    const page = await signedIn()
    const first = await page.open()
    const second = await page.open()
    expect(page.move()?.flowId).toBe(second)
    const stale = await page.request("moveEvent", { flowId: first, event: { type: "max" } })
    expect(stale.failure?.code).toBe("invariant")
    expect((await page.request("moveClose", { flowId: first })).value).toBeNull()
    expect(page.move()?.flowId).toBe(second)
  })

  it("refuses an entry at a holding the account has no line of", async () => {
    const page = await signedIn()
    const opened = await page.request("moveOpen", {
      entry: { direction: "in", holdingId: "fea-unknown" },
    })
    expect({ ok: opened.ok, code: opened.failure?.code, move: page.move() }).toEqual({
      ok: false,
      code: "invariant",
      move: undefined,
    })
  })

  it("sends nothing but through `moveSend`, from its review: no event submits, cancels or leaves the move", async () => {
    const page = await signedIn()
    const flowId = await page.open()
    await page.event(flowId, { type: "terms", accepted: true })
    await page.event(flowId, { type: "typed", text: "5" })
    await vi.waitFor(() => expect(page.move()?.view.valid).toBe(true))
    for (const type of ["submit", "cancel", "leave"]) {
      const refused = await page.request("moveEvent", { flowId, event: { type } })
      expect({ type, code: refused.failure?.code }).toEqual({ type, code: "invariant" })
    }
    for (const method of ["moveSend", "moveSubmit", "moveCancel"]) {
      expect((await page.request(method, { flowId })).failure?.code).toBe("invariant")
    }
    expect(page.move()?.step).toBe("amount")
  })
})

describe("sending a move over the bridge", () => {
  it("has the app sign the send alone of the move's requests", () => {
    const signing = Object.keys(signedRequests).filter((method) => method.startsWith("move"))
    expect({ signing, send: signedRequests.moveSend }).toEqual({
      signing: ["moveSend"],
      send: true,
    })
  })

  it("burns the quote the review shows, and replies once the burn's hash is saved, its beat following the burn", async () => {
    const [signs, answers, proves, mines] = [step(), step(), step(), step()]
    const sent: { amount: bigint; reviewed?: MoveQuote }[] = []
    const page = await signedIn({
      add: (burning) => async (_holdingId, amount, operationId, reviewed) => {
        sent.push({ amount, reviewed })
        await signs.taken
        await seed(burning, operationId)
        burning.prompting.set(true)
        await answers.taken
        burning.prompting.set(false)
        await proves.taken
        await stamp(burning)
        await mines.taken
        return MOVED
      },
    })
    const flowId = await page.review()
    const shown = BigInt(page.move()!.view.quote!.valueAtomic)
    const reply = page.request("moveSend", { flowId })
    const beat = () => page.move()?.beat
    await vi.waitFor(() => expect(beat()).toBe("preparing"))
    signs.take()
    await vi.waitFor(() => expect(beat()).toBe("signing"))
    answers.take()
    await vi.waitFor(() => expect(beat()).toBe("proving"))
    proves.take()
    expect(await reply).toEqual({ ok: true, value: { localId: MOVE_ID, txHash: BURN } })
    await vi.waitFor(() => expect(page.move()).toMatchObject({ beat: "sent", localId: MOVE_ID }))
    mines.take()
    await vi.waitFor(() => expect(beat()).toBeUndefined())
    expect({ localId: page.move()?.localId, sent }).toEqual({
      localId: MOVE_ID,
      sent: [{ amount: shown, reviewed: quoteOf(shown) }],
    })
  })

  it("refuses the send while a payment runs, and leaves the flow on its review", async () => {
    const page = await signedIn({ over: { send: () => new Promise(() => {}) } })
    const flowId = await page.review()
    void page.request("send", { amount: "5", tag: "bob" })
    await vi.waitFor(() => expect(page.held.operations.running.get()).not.toHaveLength(0))
    const refused = await page.request("moveSend", { flowId })
    expect({ code: refused.failure?.code, step: page.move()?.step }).toEqual({
      code: "operation.running",
      step: "confirm",
    })
  })

  it("refuses a payment while the send builds its move, before its burn runs as an operation", async () => {
    const builds = step()
    const page = await signedIn({
      add: () => async (_holdingId, _amount, _operationId, _reviewed, signal) => {
        await builds.taken
        if (signal?.aborted) throw new WalletError("aborted", "Cancelled")
        return MOVED
      },
    })
    const flowId = await page.review()
    const reply = page.request("moveSend", { flowId })
    const during = await page.request("send", { amount: "5", tag: "bob" })
    await page.request("moveClose", { flowId })
    builds.take()
    const ended = await reply
    const after = await page.request("send", { amount: "5", tag: "bob" })
    expect({ during: during.failure?.code, ended: ended.failure?.code, after: after.ok }).toEqual({
      during: "operation.running",
      ended: "aborted",
      after: true,
    })
  })

  it("refuses a withdrawal while the send builds its move", async () => {
    const builds = step()
    const burns: unknown[] = []
    const page = await signedIn({
      add: () => async (_holdingId, _amount, _operationId, _reviewed, signal) => {
        await builds.taken
        if (signal?.aborted) throw new WalletError("aborted", "Cancelled")
        return MOVED
      },
      over: withdrawable((...burn) => {
        burns.push(burn)
        return new Promise(() => {})
      }),
    })
    const flowId = await page.review()
    const withdrawal = await page.withdrawal()
    const reply = page.request("moveSend", { flowId })
    await vi.waitFor(() => expect(page.move()?.beat).toBe("preparing"))
    const during = await page.request("withdraw", { flowId: withdrawal })
    await page.request("moveClose", { flowId })
    builds.take()
    expect({
      during: during.failure?.code,
      ended: (await reply).failure?.code,
      burns: burns.length,
    }).toEqual({ during: "operation.running", ended: "aborted", burns: 0 })
  })

  it("refuses the send while a withdrawal's burn runs, and leaves the flow on its review", async () => {
    const page = await signedIn({ over: withdrawable(() => new Promise(() => {})) })
    const flowId = await page.review()
    const withdrawal = await page.withdrawal()
    void page.request("withdraw", { flowId: withdrawal })
    await vi.waitFor(() =>
      expect(page.held.operations.running.get().map((op) => op.flow)).toEqual(["withdraw"]),
    )
    const refused = await page.request("moveSend", { flowId })
    expect({ code: refused.failure?.code, step: page.move()?.step }).toEqual({
      code: "operation.running",
      step: "confirm",
    })
  })

  it.each([
    {
      name: "fails a send whose burn failed, and shows why on the review",
      thrown: new WalletError("move.overspent"),
      failure: "move.overspent",
      fee: FEE,
    },
    {
      name: "brings the review back with the new figures when the quote changed at send",
      thrown: new WalletError("move.quoteChanged"),
      failure: undefined,
      fee: 2n * FEE,
    },
  ])("$name", async ({ thrown, failure, fee }) => {
    let tips = FEE
    const page = await signedIn({
      fee: () => tips,
      add: () => async () => {
        tips = fee
        throw thrown
      },
    })
    const flowId = await page.review()
    const reply = await page.request("moveSend", { flowId })
    await vi.waitFor(() => expect(page.move()?.step).toBe("confirm"))
    const flow = page.move()
    expect({
      code: reply.failure?.code,
      failure: flow?.failure?.code,
      fee: flow?.view.quote?.feeAtomic,
      beat: flow?.beat,
    }).toEqual({ code: thrown.code, failure, fee: fee.toString(), beat: undefined })
  })

  it.each([
    ["Insufficient fee payer balance (required=2, available=1)", "sponsorship.paused"],
    ["Assertion failed: Gas settings exceed whitelist max_fee", "sponsorship.feesTooHigh"],
    ["Assertion failed: allowance exhausted", "sponsorship.allowanceExhausted"],
  ])(
    "shows a burn the ClaimFPC refused for %s as %s, on the review and in the reply",
    async (text, code) => {
      const page = await signedIn({
        add: () => () => Promise.reject(new Error("Proving failed", { cause: new Error(text) })),
      })
      const flowId = await page.review()
      const reply = await page.request("moveSend", { flowId })
      await vi.waitFor(() => expect(page.move()?.step).toBe("confirm"))
      expect({ reply: reply.failure?.code, failure: page.move()?.failure?.code }).toEqual({
        reply: code,
        failure: code,
      })
    },
  )

  it.each([
    {
      at: "preparing",
      name: "closing while the burn builds cancels it, and nothing is sent",
      reply: { ok: false, failure: expect.objectContaining({ code: "aborted" }) },
      records: 0,
    },
    {
      at: "proving",
      name: "closing once the burn proves lets it go on, and the send still replies",
      reply: { ok: true, value: { localId: MOVE_ID, txHash: BURN } },
      records: 1,
    },
  ])("$name", async ({ at, reply, records }) => {
    const [builds, proves] = [step(), step()]
    const page = await signedIn({
      add: (burning) => async (_holdingId, _amount, operationId, _reviewed, signal) => {
        await builds.taken
        if (signal?.aborted) throw new WalletError("aborted", "Cancelled")
        await seed(burning, operationId)
        burning.prompting.set(true)
        burning.prompting.set(false)
        await proves.taken
        await stamp(burning)
        return MOVED
      },
    })
    const flowId = await page.review()
    const sent = page.request("moveSend", { flowId })
    if (at === "proving") builds.take()
    await vi.waitFor(() => expect(page.move()?.beat).toBe(at))
    await page.request("moveClose", { flowId })
    builds.take()
    proves.take()
    expect({
      reply: await sent,
      records: page.withdrawals.list.get().records.length,
      move: page.move(),
    }).toEqual({ reply, records, move: undefined })
  })

  it("sends nothing when the passkey sheet closes, and returns to the review with no failure", async () => {
    const closed = passkeySigner(() => Promise.resolve(undefined), new Uint8Array(64))
    const page = await signedIn({
      add: (burning) => async () => {
        burning.prompting.set(true)
        try {
          await closed(Buffer.alloc(32, 7))
        } finally {
          burning.prompting.set(false)
        }
        return MOVED
      },
    })
    const flowId = await page.review()
    const reply = await page.request("moveSend", { flowId })
    await vi.waitFor(() => expect(page.move()?.step).toBe("confirm"))
    const flow = page.move()
    expect({
      code: reply.failure?.code,
      failure: flow?.failure,
      beat: flow?.beat,
      localId: flow?.localId,
    }).toEqual({ code: "aborted", failure: undefined, beat: undefined, localId: undefined })
  })
})

describe("a move out over the bridge", () => {
  /** The shares $5 of SKY's are, at 110 DAI for 100. */
  const SHARES = (5n * DAI * 100n) / 110n
  const held = { line: memoryStore(HELD).readonly }

  it("opens at the line Savings empties first, and MAX takes the shares one burn of it may", async () => {
    const page = await signedIn({
      reading: {
        ...held,
        txAmountCap: (portal) =>
          ready("txAmountCap", portal === SPARK.held.portal ? 40n * DAI : 1_000_000n * DAI),
      },
    })
    const flowId = await page.open({ direction: "out" })
    const maxed = await page.event(flowId, { type: "max" })
    await vi.waitFor(() => expect(page.move()?.view.valid).toBe(true))
    expect({
      view: page.move()?.view,
      amount: maxed.amount,
      asked: page.asked.at(-1),
    }).toMatchObject({
      view: {
        direction: "out",
        holdingId: SPARK.id,
        availableAtomic: (110n * DAI).toString(),
        maxAmount: "44",
        termsNeeded: false,
      },
      amount: { text: "44", maxed: true },
      asked: 40n * DAI,
    })
  })

  it("sends through the account's withdraw the shares its review burns, and replies once the burn's hash is saved", async () => {
    const sent: { holdingId: string; shares: bigint; reviewed?: MoveQuote }[] = []
    const page = await signedIn({
      reading: held,
      withdraw: (burning) => async (holdingId, shares, operationId, reviewed) => {
        sent.push({ holdingId, shares, reviewed })
        await seed(burning, operationId)
        await stamp(burning)
        return MOVED
      },
    })
    const flowId = await page.review({ direction: "out", holdingId: SKY.id })
    expect(page.move()?.view.quote).toEqual({
      valueAtomic: ((SHARES * SHARE_PRICE) / DAI).toString(),
      netAtomic: ((SHARES * SHARE_PRICE) / DAI - FEE).toString(),
      feeAtomic: FEE.toString(),
      protocolFeeAtomic: PROTOCOL_FEE.toString(),
    })
    expect({ reply: await page.request("moveSend", { flowId }), sent }).toEqual({
      reply: { ok: true, value: { localId: MOVE_ID, txHash: BURN } },
      sent: [{ holdingId: SKY.id, shares: SHARES, reviewed: outQuoteOf(SHARES) }],
    })
  })

  it("brings the review back with the new figures when the quote changed at send", async () => {
    let tips = FEE
    const page = await signedIn({
      fee: () => tips,
      reading: held,
      withdraw: () => async () => {
        tips = 2n * FEE
        throw new WalletError("move.quoteChanged")
      },
    })
    const flowId = await page.review({ direction: "out", holdingId: SKY.id })
    const reply = await page.request("moveSend", { flowId })
    await vi.waitFor(() => expect(page.move()?.view.quote?.feeAtomic).toBe((2n * FEE).toString()))
    const flow = page.move()
    expect({ code: reply.failure?.code, step: flow?.step, failure: flow?.failure }).toEqual({
      code: "move.quoteChanged",
      step: "confirm",
      failure: undefined,
    })
  })
})
