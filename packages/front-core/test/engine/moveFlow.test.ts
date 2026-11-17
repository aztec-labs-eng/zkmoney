// @vitest-environment node
// The move sheet's Coordinator: the terms each vault needs, MAX either way, the limits, and a quote
// that changed at send bringing the review back.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { parseUnits } from "viem"
import { WalletError } from "../../src/engine/errors"
import type { HoldingLine } from "../../src/engine/holdings"
import {
  moveFlowInitial,
  openMoveFlow,
  type MoveFlow,
  type MoveFlowDeps,
  type MoveFlowEntry,
} from "../../src/engine/moveFlow"
import { moveFlowTransition } from "../../src/engine/moveFlowTransition"
import { selectMoveQuote, type MoveInputs, type MoveRules } from "../../src/engine/moveQuoteView"
import type { MoveQuote } from "../../src/engine/moveTransition"
import type { SavingsLine, SavingsLineFigures, SavingsPosition } from "../../src/engine/savingsLine"
import type { ReadonlyStore } from "../../src/engine/store"

const ONE = 10n ** 18n
/** Main's withdrawal limit, in dollars. */
const LIMIT = 100n * ONE
const LEDGER = { basis: 0n, counted: 0, shares: 0n, excluded: [] }
const SKY = { id: "fea-sky", held: { portal: `0x${"5d".repeat(20)}` } } as HoldingLine
const VAULT = { id: "fea-vault", held: { portal: `0x${"6e".repeat(20)}` } } as HoldingLine
const WORDS = { [SKY.id]: { rateName: "Sky" }, [VAULT.id]: { rateName: "Vault" } }
const RULES: MoveRules = {
  amountAtomic: (text) =>
    /^\d+(\.\d+)?$/.test(text) && Number(text) > 0 ? parseUnits(text, 18) : undefined,
  floorToCents: (atomic, decimals) => {
    const cents = atomic / 10n ** BigInt(decimals - 2)
    return `${cents / 100n}.${String(cents % 100n).padStart(2, "0")}`
  },
  withdrawalLimitProblem: (debit) => (debit > LIMIT ? "public" : undefined),
  withdrawalMaxAtomic: (spendable) => (spendable > LIMIT ? LIMIT : spendable),
  sharesBurnLimitProblem: (shares, cap) =>
    cap !== undefined && shares > cap ? "protocol" : undefined,
  sharesBurnMax: (shares, cap) => (cap !== undefined && shares > cap ? cap : shares),
}
/** 100 shares worth $105. */
const POSITION: SavingsPosition = {
  shares: 100n * ONE,
  value: 105n * ONE,
  sharePrice: (105n * ONE) / 100n,
  readAt: 1,
  shareDecimals: 18,
  assetDecimals: 18,
}
/** An 18-decimal asset's price, which a move in quotes in. */
const PRICE = { assetDecimals: 18 } as SavingsLineFigures["price"]
const held = (line: HoldingLine, position: SavingsPosition | null = null) => ({
  line,
  price: PRICE,
  ...(position ? { shares: position.shares } : {}),
  position,
  ledger: LEDGER,
})
const savingsOf = (...lines: ReturnType<typeof held>[]): SavingsLine => ({
  lines,
  hydrated: true,
  linesRead: "ready",
  sharesReadAt: new Map(),
  sharesAnchor: new Map(),
})

/** What each quote charges, in dollars; a test raises it to move the fee between quotes. */
let fee: bigint
/** A burn under `below` leaves too little for the tips, which a quote then names. */
let refusing: { below: bigint; tips: bigint } | undefined
const quoteOf = (direction: string, amount: bigint): MoveQuote => {
  if (refusing && amount < refusing.below)
    throw new WalletError("move.tipsExceedAmount", undefined, {
      data: { tips: String(refusing.tips) },
    })
  const value = direction === "in" ? amount : (amount * 105n) / 100n
  return {
    routed: value - fee,
    relayerTip: 0n,
    conversionOut: value - fee,
    conversionMinOut: value - fee,
    expectedOut: value,
    minOut: value,
    withdrawalFee: 0n,
  }
}
const entry = <T>(read: () => T) =>
  ({ read: async () => read(), refresh: () => {} } as unknown as ReturnType<
    NonNullable<MoveFlowDeps["moveQuote"]>
  > &
    ReadonlyStore<T>)

interface At {
  savings: SavingsLine
  main?: bigint
  savingsCap?: bigint
  targets?: ReadonlyMap<string, readonly string[]>
  add?: (signal?: AbortSignal) => Promise<unknown>
  seeded?: boolean
}

/** The flow as a view drives it: each change reads the quote of the ask it shows. */
function open(start: MoveFlowEntry, at: At) {
  const vaultSwapTargets = at.targets ?? new Map()
  const inputs: MoveInputs<{ rateName: string }> = {
    savings: at.savings,
    words: WORDS,
    vaultSwapTargets,
    wallet: { main: { atomic: at.main ?? 50n * ONE }, readThisSession: true },
    savingsCap: at.savingsCap,
    rules: RULES,
  }
  const deps: MoveFlowDeps = {
    initial: moveFlowInitial(start),
    moveQuote: (_id, direction, amount) => entry(() => quoteOf(direction, amount)),
    vaultSwapQuote: (_from, _to, amount) => entry(() => quoteOf("in", amount)),
    moves: async () => ({
      add: async (_id, _amount, _op, _quote, signal) =>
        (await (at.add ?? (async () => undefined))(signal)) as never,
      withdraw: async () => undefined as never,
      vaultSwap: async () => undefined as never,
    }),
    operationId: () => "op",
    seeded: () => at.seeded ?? false,
    isPasskeyCancelled: () => false,
    failureCodeOf: (e) => (e instanceof WalletError ? e.code : "unknown"),
    failed: () => seen.failed++,
    reportError: () => seen.reported++,
  }
  /**
   * What the proving attempt last reported, how often the flow closed its surface, and how often a
   * failed move was counted and shown.
   */
  const seen = { outcome: "", closes: 0, failed: 0, reported: 0 }
  const outcome = {
    start: () => (seen.outcome = "start"),
    finish: () => (seen.outcome = "finish"),
    cancel: () => (seen.outcome = "cancel"),
  }
  const onClose = () => seen.closes++
  const flow = openMoveFlow(deps, () => ({ view: view(), vaultSwapTargets, outcome, onClose }))
  const view = () => selectMoveQuote(flow.state.get(), inputs)
  let quoting: ReadonlyStore<undefined> | undefined
  let off = () => {}
  const follow = () => {
    const store = flow.quote(view().ask)
    if (store === quoting) return
    off()
    quoting = store
    off = store.subscribe(() => {})
  }
  flow.state.subscribe(follow)
  follow()
  return { flow, view, seen, inputs, follow, settle: () => vi.advanceTimersByTimeAsync(400) }
}

beforeEach(() => {
  vi.useFakeTimers()
  fee = 2n * ONE
  refusing = undefined
})

/** A move's burn held open until `land` or `fail`, rejecting as a cancel once its signal aborts. */
function heldBurn() {
  const burn = {
    signal: undefined as AbortSignal | undefined,
    sends: 0,
    land: () => {},
    fail: (_error: Error) => {},
  }
  const add = (signal?: AbortSignal) =>
    new Promise((resolve, reject) => {
      burn.sends++
      burn.signal = signal
      burn.land = () => resolve(undefined)
      burn.fail = reject
      signal?.addEventListener("abort", () => reject(new WalletError("aborted")))
    })
  return { burn, add }
}
afterEach(() => vi.useRealTimers())

describe("moveFlowTransition", () => {
  it("raises the revision on every change and keeps the state through one that changes nothing", () => {
    const s = moveFlowInitial({ direction: "in" })
    const typed = moveFlowTransition(s, { type: "typed", text: "5" })
    expect(typed.revision).toBe(s.revision + 1)
    expect(moveFlowTransition(typed, { type: "go", step: "amount" })).toBe(typed)
  })

  it("keeps the step on working until the send ends", () => {
    const working = moveFlowTransition(moveFlowInitial({ direction: "in" }), {
      type: "submitted",
      operationId: "op",
    })
    expect(moveFlowTransition(working, { type: "go", step: "confirm" })).toBe(working)
    const source = { type: "source", holdingId: VAULT.id, text: "1", dropInto: false } as const
    expect(moveFlowTransition(working, source)).toBe(working)
  })
})

describe("openMoveFlow", () => {
  it("takes the terms of the vault a move in goes into, and never lets one vault's stand for another's", () => {
    const { flow, view } = open({ direction: "in" }, { savings: savingsOf(held(SKY), held(VAULT)) })
    expect(view().termsNeeded).toBe(true)
    flow.accept(true)
    expect(view().termsNeeded).toBe(false)
    flow.pickSource(VAULT.id)
    expect(view()).toMatchObject({ termsNeeded: true, accepted: false })
    flow.pickSource(SKY.id)
    expect(view().termsNeeded).toBe(false)
  })

  it("asks no terms to move out to Main, and the terms of the vault a switch lands in", () => {
    const { flow, view } = open(
      { direction: "out" },
      {
        savings: savingsOf(held(SKY, POSITION), held(VAULT)),
        targets: new Map([[SKY.id, [VAULT.id]]]),
      },
    )
    expect(view().termsNeeded).toBe(false)
    flow.pickDestination(VAULT.id)
    expect(view()).toMatchObject({ termsNeeded: true, termsRow: { id: VAULT.id } })
    flow.accept(true)
    expect(view().termsNeeded).toBe(false)
    flow.pickDestination(undefined)
    expect(view()).toMatchObject({ termsNeeded: false, termsRow: undefined })
  })

  it.each([
    {
      name: "in, the whole of Main",
      direction: "in" as const,
      at: { savings: savingsOf(held(SKY)), main: (50_256n * ONE) / 1000n },
      text: "50.25",
      burn: (50_256n * ONE) / 1000n,
    },
    {
      name: "in, up to Main's limit",
      direction: "in" as const,
      at: { savings: savingsOf(held(SKY)), main: 150n * ONE },
      text: "100.00",
      burn: LIMIT,
    },
    {
      name: "out, every share",
      direction: "out" as const,
      at: { savings: savingsOf(held(SKY, POSITION)) },
      text: "105.00",
      burn: POSITION.shares,
    },
    {
      name: "out, up to the network's maximum per burn",
      direction: "out" as const,
      at: { savings: savingsOf(held(SKY, POSITION)), savingsCap: 40n * ONE },
      text: "42.00",
      burn: 40n * ONE,
    },
  ])("MAX moves $name, shows it to the cent and pays no fee on top", async (c) => {
    const { flow, view, settle } = open({ direction: c.direction, amount: "1" }, c.at)
    flow.max()
    await settle()
    expect(view()).toMatchObject({
      text: c.text,
      burnAtomic: c.burn,
      feeOnTop: false,
      quoted: { amount: c.burn },
      valid: true,
    })
    flow.typed("2")
    expect(view()).toMatchObject({ text: "2", feeOnTop: c.direction === "in" })
  })

  it("keeps MAX's last figure while the balance it follows is gone", () => {
    const { flow, view, inputs, follow } = open(
      { direction: "in" },
      { savings: savingsOf(held(SKY)), main: 50n * ONE },
    )
    flow.max()
    expect(view().text).toBe("50.00")
    inputs.wallet = { main: { atomic: 60n * ONE }, readThisSession: true }
    follow()
    expect(view().text).toBe("60.00")
    inputs.wallet = { main: { atomic: 0n }, readThisSession: true }
    follow()
    expect(view()).toMatchObject({ text: "60.00", problem: "overspent" })
  })

  it("keeps MAX's last figure while nothing can price the move", () => {
    const unpriced: ReturnType<typeof held> = { ...held(SKY), price: undefined }
    const { flow, view, inputs, follow } = open(
      { direction: "in" },
      { savings: savingsOf(unpriced), main: 50n * ONE },
    )
    flow.max()
    inputs.wallet = { main: { atomic: 60n * ONE }, readThisSession: true }
    follow()
    inputs.wallet = { main: { atomic: 0n }, readThisSession: true }
    follow()
    expect(view()).toMatchObject({ ask: undefined, text: "60.00" })
  })

  it.each([
    {
      name: "a move in past Main's limit",
      direction: "in" as const,
      at: { savings: savingsOf(held(SKY)), main: 200n * ONE },
      typed: "150",
      limit: "public",
    },
    {
      name: "a move in whose fee on top takes it past Main's limit",
      direction: "in" as const,
      at: { savings: savingsOf(held(SKY)), main: 200n * ONE },
      typed: "99",
      limit: "public",
    },
    {
      name: "a move out past the network's maximum per burn",
      direction: "out" as const,
      at: { savings: savingsOf(held(SKY, POSITION)), savingsCap: 40n * ONE },
      typed: "60",
      limit: "protocol",
    },
  ])("holds $name, names the limit, and lets MAX resolve it", async (c) => {
    const { flow, view, settle } = open({ direction: c.direction, amount: c.typed }, c.at)
    await settle()
    expect(view()).toMatchObject({ limitNotice: c.limit, problem: undefined, valid: false })
    flow.max()
    await settle()
    expect(view()).toMatchObject({ limitNotice: undefined, valid: true })
  })

  it("brings the review back with the new fee when the quote changed at send, and sends nothing", async () => {
    let sends = 0
    const add = async () => {
      sends++
      fee = 3n * ONE
      throw new WalletError("move.quoteChanged")
    }
    const { flow, view, settle } = open(
      { direction: "in", amount: "10" },
      { savings: savingsOf(held(SKY)), add },
    )
    await settle()
    flow.go("confirm")
    flow.accept(true)
    expect(view()).toMatchObject({ valid: true, quoted: { amount: 12n * ONE, fee: 2n * ONE } })
    await flow.submit()
    expect(flow.state.get()).toMatchObject({ step: "confirm", requoted: { fee: 3n * ONE } })
    expect(view().quoted).toMatchObject({ amount: 12n * ONE, fee: 3n * ONE })
    expect(sends).toBe(1)
  })
  it("burns the tips a quote refused on top of a move in, and names them in dollars on a move out", async () => {
    refusing = { below: 13n * ONE, tips: 3n * ONE }
    const moveIn = open({ direction: "in", amount: "10" }, { savings: savingsOf(held(SKY)) })
    await moveIn.settle()
    expect(moveIn.view().quoted).toMatchObject({ amount: 13n * ONE, net: 11n * ONE })
    refusing = { below: 1000n * ONE, tips: 10n * ONE }
    const moveOut = open(
      { direction: "out", amount: "21" },
      { savings: savingsOf(held(SKY, POSITION)) },
    )
    await moveOut.settle()
    expect(moveOut.view()).toMatchObject({
      quoted: undefined,
      valid: false,
      current: { error: { fee: (105n * ONE) / 10n } },
    })
  })

  it("sends nothing until the terms are accepted, and one move however often it is confirmed", async () => {
    const { burn, add } = heldBurn()
    const { flow, settle } = open(
      { direction: "in", amount: "10" },
      { savings: savingsOf(held(SKY)), add },
    )
    await settle()
    flow.go("confirm")
    await flow.submit()
    expect(burn.sends).toBe(0)
    flow.accept(true)
    const sending = Promise.all([flow.submit(), flow.submit()])
    await vi.advanceTimersByTimeAsync(0)
    flow.go("confirm")
    void flow.submit()
    await vi.advanceTimersByTimeAsync(0)
    expect(burn.sends).toBe(1)
    burn.land()
    await sending
  })

  it.each([
    { name: "cancels a burn that still builds", seeded: false, aborted: true, outcome: "cancel" },
    { name: "leaves a seeded burn to run on", seeded: true, aborted: false, outcome: "finish" },
  ])("closing the flow $name", async (c) => {
    const { burn, add } = heldBurn()
    const { flow, seen, settle } = open(
      { direction: "in", amount: "10" },
      { savings: savingsOf(held(SKY)), add, seeded: c.seeded },
    )
    await settle()
    flow.go("confirm")
    flow.accept(true)
    const sending = flow.submit()
    await vi.advanceTimersByTimeAsync(0)
    flow.close()
    expect(burn.signal?.aborted).toBe(c.aborted)
    burn.land()
    await sending
    expect(flow.state.get()).toMatchObject({ closed: true, step: "working" })
    expect(seen).toEqual({ outcome: c.outcome, closes: 1, failed: 0, reported: 0 })
  })

  it.each([
    { name: "leaving for the bell", seeded: false, end: (flow: MoveFlow) => flow.leave() },
    { name: "closing past the seed", seeded: true, end: (flow: MoveFlow) => flow.close() },
  ])("lets the burn run on after $name, and counts but shows nothing it throws", async (c) => {
    const { burn, add } = heldBurn()
    const { flow, seen, settle } = open(
      { direction: "in", amount: "10" },
      { savings: savingsOf(held(SKY)), add, seeded: c.seeded },
    )
    await settle()
    flow.go("confirm")
    flow.accept(true)
    const sending = flow.submit()
    await vi.advanceTimersByTimeAsync(0)
    c.end(flow)
    expect(burn.signal?.aborted).toBe(false)
    burn.fail(new WalletError("move.overspent"))
    await sending
    expect(flow.state.get()).toMatchObject({ closed: true, step: "working" })
    expect(seen).toEqual({ outcome: "finish", closes: 1, failed: 1, reported: 0 })
  })
})
