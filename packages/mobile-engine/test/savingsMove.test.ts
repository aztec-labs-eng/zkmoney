import { createPace } from "@obsidion/core/cadence"
import { WalletError } from "@obsidion/core/errors"
import type { HoldingWords } from "@obsidion/config-client"
import {
  createTermsAcceptances,
  memoryBackend,
  memoryStore,
  openDatabase,
  queries,
  type MoveQuote,
  type MoveRecord,
  type SavingsLine,
  type SavingsLineFigures,
} from "@obsidion/front-core/headless"
import { movePrices } from "@obsidion/wallet-features/flows/savings/movePrice"
import { describe, expect, it, vi } from "vitest"
import { moveSavings, quoteSavingsMove, type SavingsMoveSession } from "../src/app/savingsMove"
import type { SavingsMove, SavingsMoveAsk } from "../src/protocol"

const ONE = 10n ** 18n
const SKY = "fea-sky"
const RATE = (45n * ONE) / 1000n
const BENEFICIARY = `0x${"be".repeat(20)}`
const WORDS = {
  rateName: "Sky Savings Rate",
  provider: "Sky",
  terms: [{ label: "Sky's terms", url: "https://sky.test/terms" }],
} as HoldingWords
const STEAK = "steakhouse-usdc"
const STEAK_RATE = (4n * ONE) / 100n
const STEAK_WORDS = {
  rateName: "Steakhouse Prime on Morpho",
  provider: "Morpho",
  terms: [{ label: "Morpho's terms", url: "https://morpho.test/terms" }],
} as HoldingWords
/** Dollars as the bridge carries them. */
const usd = (atomic: bigint) => ({ atomic: atomic.toString(), decimals: 18 })

/** A line whose moves the ledger has not counted yet. */
const LEDGER = { basis: 0n, counted: 0, shares: 0n, excluded: [] }

/** Sky's vault, where 100 shares redeem for $105 of USDS. */
const sky = (exitOnly = false) =>
  ({
    line: { id: SKY, exitOnly, rail: "executor", held: { portal: `0x${"0b".repeat(20)}` } },
    price: { assetSymbol: "USDS", assetDecimals: 18, rate: RATE },
    shares: 100n * ONE,
    position: {
      shares: 100n * ONE,
      value: 105n * ONE,
      assetDecimals: 18,
      shareDecimals: 18,
      rate: RATE,
    },
    ledger: LEDGER,
  } as unknown as SavingsLineFigures)

/** Steakhouse's vault, after Sky's, where `held` shares are worth $1.20 each in USDC. */
const steak = (held: bigint) =>
  ({
    line: {
      id: STEAK,
      exitOnly: false,
      rail: "executor",
      held: { portal: `0x${"0c".repeat(20)}` },
    },
    price: { assetSymbol: "USDC", assetDecimals: 18, rate: STEAK_RATE },
    shares: held,
    position: {
      shares: held,
      value: (held * 6n) / 5n,
      assetDecimals: 18,
      shareDecimals: 18,
      rate: STEAK_RATE,
    },
    ledger: LEDGER,
  } as unknown as SavingsLineFigures)

/**
 * An account whose wallet holds $50, with Sky's vault, whose rail takes `fee` out of each move and
 * pays $0.05 of it to the executor's beneficiary. With `steak`, Steakhouse's vault holds that many
 * shares too.
 */
function world({
  main = 50n * ONE,
  exitOnly = false,
  words = true,
  steak: steakShares,
  rebuilding,
}: {
  main?: bigint
  exitOnly?: boolean
  words?: boolean
  steak?: bigint
  rebuilding?: true
} = {}) {
  const query = queries({
    pace: createPace({ signalled: true }),
    visible: memoryStore(true).readonly,
    now: () => 1,
  })
  const rail = { fee: ONE / 4n, refuse: undefined as unknown }
  const moveQuote = query<[string, "in" | "out", bigint], MoveQuote>("moveQuote", {
    load: async (_line, direction, amount) => {
      if (rail.refuse) throw rail.refuse
      // A move out burns shares, each worth $1.05.
      const out = direction === "in" ? amount : (amount * 105n) / 100n
      return {
        expectedOut: out,
        conversionOut: out - rail.fee,
        withdrawalFee: ONE / 20n,
        feeBeneficiary: BENEFICIARY,
      } as MoveQuote
    },
  })
  const savingsLine = memoryStore<SavingsLine>({
    lines: steakShares === undefined ? [sky(exitOnly)] : [sky(exitOnly), steak(steakShares)],
    hydrated: true,
    sharesReadAt: new Map(),
  })
  const balance = memoryStore({ readThisSession: true, main: { atomic: main } })
  const ran = (record: Partial<MoveRecord>) => Promise.resolve(record as MoveRecord)
  const moves = {
    add: vi.fn((..._: unknown[]) => ran({ withdrawalLocalId: "burn-1" })),
    withdraw: vi.fn((..._: unknown[]) => ran({ withdrawalLocalId: "burn-1" })),
  }
  const cap = { read: () => Promise.resolve(10_000n * ONE) }
  const session = {
    savingsLine: savingsLine.readonly,
    balances: { view: balance.readonly },
    accountSync: { balance: memoryStore(rebuilding ? { rebuilding } : undefined).readonly },
    movePrice: movePrices(query, { moveQuote, vaultSwapQuote: null }),
    moveQuote,
    moveCommands: { ready: () => Promise.resolve(moves) },
    termsAcceptances: createTermsAcceptances({ db: openDatabase(memoryBackend()) }),
    withdrawals: {
      get: (id: string) => Promise.resolve(id === "burn-1" ? { l2TxHash: "0xb1" } : undefined),
    },
    page: {
      config: { holdingCopy: words ? { [SKY]: WORDS, [STEAK]: STEAK_WORDS } : {} },
      chain: { currentTxAmountCap: cap, txAmountCap: () => cap },
    },
  } as unknown as SavingsMoveSession
  return { session, rail, moves, balance }
}

const IN: SavingsMoveAsk = { direction: "in", holding: SKY, amount: "10" }
const ADD: SavingsMove = { ...IN, direction: "in", terms: SKY }
const VAULT = { id: SKY, symbol: "USDS", name: "Sky Savings Rate", rate: RATE.toString() }

describe("quoteSavingsMove", () => {
  it("prices a move in with its fee on top, so Savings receives what was typed", async () => {
    expect(await quoteSavingsMove(world().session, IN)).toEqual({
      direction: "in",
      vault: { ...VAULT, terms: { provider: "Sky", links: WORDS.terms } },
      available: usd(50n * ONE),
      max: usd(50n * ONE),
      feeOnTop: true,
      price: {
        leaves: usd((1025n * ONE) / 100n),
        lands: usd(10n * ONE),
        fee: usd(ONE / 4n),
        protocolFee: { amount: usd(ONE / 20n), to: BENEFICIARY },
      },
      choices: [SKY],
      problems: [],
    })
  })

  it("offers every listed vault moving in, and each one with shares moving out", async () => {
    const { session } = world({ steak: 0n })
    expect((await quoteSavingsMove(session, IN)).choices).toEqual([SKY, STEAK])
    const out = { direction: "out", amount: "1" } as const
    expect((await quoteSavingsMove(session, out)).choices).toEqual([SKY])
    expect((await quoteSavingsMove(world({ steak: ONE }).session, out)).choices).toEqual([
      SKY,
      STEAK,
    ])
  })

  it("goes into the vault the person picks, with its provider's terms to accept", async () => {
    const quote = await quoteSavingsMove(world({ steak: 0n }).session, { ...IN, holding: STEAK })
    expect(quote.vault).toEqual({
      id: STEAK,
      symbol: "USDC",
      name: STEAK_WORDS.rateName,
      rate: STEAK_RATE.toString(),
      terms: { provider: "Morpho", links: STEAK_WORDS.terms },
    })
  })

  it("moves out of the vault the person picks, up to what it holds", async () => {
    const { session } = world({ steak: 10n * ONE })
    const ask = { direction: "out", amount: "5" } as const
    expect(await quoteSavingsMove(session, ask)).toMatchObject({
      vault: { id: SKY },
      available: usd(105n * ONE),
    })
    expect(await quoteSavingsMove(session, { ...ask, holding: STEAK })).toMatchObject({
      vault: { id: STEAK, name: STEAK_WORDS.rateName },
      available: usd(12n * ONE),
      problems: [],
    })
  })

  it("prices a move out at the vault's worth, the fee taken out of what leaves", async () => {
    const quote = await quoteSavingsMove(world().session, { direction: "out", amount: "21" })
    expect(quote).toMatchObject({
      direction: "out",
      vault: VAULT,
      available: usd(105n * ONE),
      feeOnTop: false,
      price: { leaves: usd(21n * ONE), lands: usd((2075n * ONE) / 100n), fee: usd(ONE / 4n) },
    })
    expect(quote.vault).not.toHaveProperty("terms")
  })

  it("moves the whole wallet under MAX, with nothing on top", async () => {
    const quote = await quoteSavingsMove(world().session, { ...IN, amount: "", max: true })
    expect(quote).toMatchObject({
      feeOnTop: false,
      price: { leaves: usd(50n * ONE), lands: usd((4975n * ONE) / 100n) },
    })
  })

  it("moves a Savings whose vaults the profile no longer lists only out", async () => {
    const quote = await quoteSavingsMove(world({ exitOnly: true }).session, IN)
    expect(quote).toMatchObject({ direction: "out", available: usd(105n * ONE), feeOnTop: false })
  })

  it("says nothing of a wallet whose $0 is not known", async () => {
    const quote = await quoteSavingsMove(world({ main: 0n, rebuilding: true }).session, IN)
    expect(quote).not.toHaveProperty("available")
    expect(quote.problems).toEqual([])
  })

  const tips = new WalletError("move.tipsExceedAmount", undefined, { data: { tips: String(ONE) } })
  it.each([
    {
      name: "more than the wallet holds",
      ask: { amount: "60" },
      problems: [{ kind: "overspent" }],
    },
    {
      name: "a fee on top the wallet can't pay",
      ask: { amount: "49.90" },
      problems: [{ kind: "feeOverspent", amount: usd((5015n * ONE) / 100n) }],
      priced: true,
    },
    {
      name: "a move over the public limit",
      over: { main: 8_000n * ONE },
      ask: { amount: "6000" },
      problems: [{ kind: "limit", limit: "public" }],
      priced: true,
    },
    {
      name: "a vault without words for its terms",
      over: { words: false },
      problems: [{ kind: "noTerms" }],
    },
    {
      name: "a fee the rail says the move can't cover, in the vault's worth",
      refuse: tips,
      ask: { direction: "out" as const },
      problems: [{ kind: "price", fee: usd((105n * ONE) / 100n) }],
    },
    { name: "a figure that is no amount", ask: { amount: "1.234" }, problems: [] },
  ])("lists what stops $name", async ({ over, refuse, ask, problems, priced = false }) => {
    const { session, rail } = world(over)
    rail.refuse = refuse
    const quote = await quoteSavingsMove(session, { ...IN, ...ask })
    expect(quote.problems).toEqual(problems)
    expect("price" in quote).toBe(priced)
  })
})

describe("moveSavings", () => {
  it.each([
    { name: "adds", move: ADD, run: "add" as const, burn: (1025n * ONE) / 100n },
    {
      name: "withdraws",
      move: { direction: "out", amount: "21" } as SavingsMove,
      run: "withdraw" as const,
      burn: 20n * ONE,
    },
  ])("$name at the price its last quote read, which front-core checks again", async (t) => {
    const { session, moves } = world()
    await quoteSavingsMove(session, t.move)
    expect(await moveSavings(session, t.move)).toEqual({ txHash: "0xb1" })
    expect(moves[t.run]).toHaveBeenCalledWith(
      SKY,
      t.burn,
      expect.any(String),
      expect.objectContaining({ feeBeneficiary: BENEFICIARY }),
    )
  })

  it.each([
    { name: "into", move: { ...ADD, holding: STEAK, terms: STEAK }, run: "add" as const },
    {
      name: "out of",
      move: { direction: "out", holding: STEAK, amount: "5" },
      run: "withdraw" as const,
    },
  ])("moves $name the vault the person picked", async ({ move, run }) => {
    const { session, moves } = world({ steak: 10n * ONE })
    await quoteSavingsMove(session, move as SavingsMove)
    await moveSavings(session, move as SavingsMove)
    expect(moves[run]).toHaveBeenCalledWith(
      STEAK,
      expect.any(BigInt),
      expect.any(String),
      expect.anything(),
    )
  })

  it.each([
    { name: "no quote of the move", code: "move.quoteChanged", change: () => {} },
    {
      name: "a wallet that no longer holds it",
      code: "move.overspent",
      change: (w: ReturnType<typeof world>) =>
        w.balance.set({ readThisSession: true, main: { atomic: ONE } }),
      quoted: true,
    },
    {
      name: "terms accepted for another vault",
      code: "invariant",
      move: { ...ADD, terms: "other" },
      quoted: true,
    },
    {
      name: "a move into the vault picked with the other vault's terms",
      code: "invariant",
      over: { steak: 0n },
      move: { ...ADD, holding: STEAK },
      quoted: true,
    },
    {
      name: "a move in where Savings only lets money out",
      code: "move.exitOnly",
      over: { exitOnly: true },
    },
    {
      name: "a move over the public limit",
      code: "withdraw.overPublicLimit",
      over: { main: 8_000n * ONE },
      move: { ...ADD, amount: "6000" },
    },
  ])("refuses $name before its burn", async ({ code, change, quoted, move = ADD, over }) => {
    const w = world(over)
    if (quoted) await quoteSavingsMove(w.session, move)
    change?.(w)
    await expect(moveSavings(w.session, move)).rejects.toMatchObject({ code })
    expect(w.moves.add).not.toHaveBeenCalled()
  })

  it("reads the rail again for the next quote once the burn refused a changed quote", async () => {
    const { session, rail, moves } = world()
    await quoteSavingsMove(session, IN)
    rail.fee = ONE / 2n
    moves.add.mockRejectedValueOnce(new WalletError("move.quoteChanged"))
    await expect(moveSavings(session, ADD)).rejects.toMatchObject({ code: "move.quoteChanged" })
    expect((await quoteSavingsMove(session, IN)).price?.fee).toEqual(usd(ONE / 2n))
  })

  it("remembers a vault's terms once a move into it is confirmed, for that vault only", async () => {
    const { session } = world({ steak: 10n * ONE })
    const accepted = async (ask: SavingsMoveAsk) =>
      (await quoteSavingsMove(session, ask)).vault?.termsAccepted
    expect(await accepted(IN)).toBeUndefined()

    await moveSavings(session, ADD)
    expect(await accepted(IN)).toBe(true)
    expect(await accepted({ ...IN, holding: STEAK })).toBeUndefined()
  })
})
