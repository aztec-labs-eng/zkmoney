/**
 * The move flow over the bridge: the app opens it at a vault, moves it with events and closes it.
 * The flow quotes each figure it settles on, and sends nothing.
 */
import type { HoldingWords } from "@obsidion/config-client"
import {
  memoryStore,
  type HoldingLine,
  type MoveQuote,
  type QueryEntry,
  type SavingsLine,
  type SavingsLineFigures,
} from "@obsidion/front-core"
import { afterEach, describe, expect, it, vi } from "vitest"
import type { MoveReads } from "../src/app/move"
import type { EngineSavings, MoveFlowState } from "../src/protocol"
import { account, holding, running, SIGN_IN, unanswered } from "./harness"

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

/** A move in of `amount` DAI: the tips come out of it, and the rest lands. */
const quoteOf = (amount: bigint): MoveQuote => ({
  routed: amount - FEE,
  relayerTip: FEE - PROTOCOL_FEE,
  conversionOut: amount - FEE,
  conversionMinOut: amount - FEE,
  expectedOut: amount,
  minOut: amount,
  withdrawalFee: PROTOCOL_FEE,
})

const ready = <T>(name: string, value: T): QueryEntry<T> => ({
  ...unanswered<T>(name),
  get: () => ({ status: "ready", value, refreshing: false }),
})

/** The reads of an account with one Sky line, recording each amount a quote is read for. */
function reads(asked: bigint[]): MoveReads {
  return {
    line: memoryStore(SAVINGS).readonly,
    words: { [SKY.id]: { rateName: "Sky" } as unknown as HoldingWords },
    quote: (_holdingId, _direction, amount) => ({
      ...unanswered<MoveQuote>("moveQuote"),
      read: async () => {
        asked.push(amount)
        return quoteOf(amount)
      },
    }),
    vaultSwapQuote: () => unanswered("vaultSwapQuote"),
    vaultSwapTargets: memoryStore(new Map()).readonly,
    txAmountCap: () => ready("txAmountCap", 1_000_000n * DAI),
    portal: `0x${"02".repeat(20)}`,
  }
}

const stops: (() => void)[] = []
afterEach(() => stops.splice(0).forEach((stop) => stop()))

interface Reply {
  ok: boolean
  value?: never
  failure?: { code: string }
}

/** The engine signed in to an account with 10,000 DAI in Main and one Sky line. */
async function signedIn() {
  const asked: bigint[] = []
  const held = account(
    { savings: memoryStore(LINES).readonly, moves: reads(asked) },
    { read: () => Promise.resolve(10_000n * DAI) },
  )
  const page = running(holding(held))
  stops.push(page.stop, () => page.engine.close())
  await page.request("signIn", SIGN_IN)
  const request = async (method: string, params: unknown) =>
    (await page.request(method, JSON.stringify(params))) as Reply
  const move = () => page.states.at(-1)?.account?.savings?.move?.flow
  /** Opens a move in at the Sky line, once Main's balance from this launch is in. */
  const open = async () => {
    const opened = await request("moveOpen", { entry: { direction: "in", holdingId: SKY.id } })
    const { flowId } = opened.value as unknown as { flowId: string }
    await vi.waitFor(() => expect(move()?.view.maxAmount).toBeDefined())
    return flowId
  }
  const event = async (flowId: string, event: object) =>
    (await request("moveEvent", { flowId, event })).value as unknown as MoveFlowState
  return { request, move, open, event, asked }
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

  it("refuses to send: no event or request submits, cancels or leaves the move", async () => {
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
