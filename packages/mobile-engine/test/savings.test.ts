import { createPace } from "@obsidion/core/cadence"
import type {
  HoldingPrice,
  MoveItem,
  MoveRecord,
  MoveState,
  QueryState,
  SavingsLine,
  SavingsLineFigures,
  SavingsMoveTiming,
} from "@obsidion/front-core/headless"
import {
  createMilestones,
  memoryBackend,
  memoryStore,
  moveNowEta,
  openDatabase,
  savingsMoveEta,
  startRuntime,
  task,
} from "@obsidion/front-core/headless"
import type { HoldingWords } from "@obsidion/config-client"
import { describe, expect, it, vi } from "vitest"
import { fmt } from "@obsidion/wallet-features/fmt"
import rowCopy from "@obsidion/wallet-features/savings/SavingsMoveRow/SavingsMoveRow.copy"
import moveCopy from "@obsidion/wallet-features/savings/savingsMove.copy"
import { etaPhrase, savingsEtaCopy } from "@obsidion/wallet-features/savings/savingsEta"
import { activityItems } from "../src/app/activity"
import {
  dropSavedWait,
  movesLanded,
  openSavings,
  savingsMoveRow,
  selectSavingsView,
} from "../src/app/savings"

const E18 = 10n ** 18n
const SKY = "fea-sky-v6"
const STEAK = "steakhouse-usdc"

/** A vault whose share redeems for `sharePrice` of an 18-decimal asset named `symbol`. */
const price = (symbol: string, sharePrice = E18, rate?: bigint): HoldingPrice => ({
  sharePrice,
  shareDecimals: 18,
  shareSymbol: `s${symbol}`,
  assetDecimals: 18,
  assetSymbol: symbol,
  ...(rate !== undefined && { rate }),
  readAt: 1,
})

const USDS_VAULT = fmt(moveCopy.vaultName, { symbol: "USDS" })

const PRICES = new Map([
  [SKY, price("USDS")],
  [STEAK, price("USDC", 2n * E18)],
])

/** A move's row as the feed lists it, through Sky unless `over` names another holding. */
const moveItem = (over: Partial<MoveRecord>, state: MoveState = { kind: "pending" }): MoveItem =>
  ({
    kind: "move",
    id: "move:1",
    ts: 1,
    direction: "out",
    pending: true,
    move: { holdingId: SKY, direction: "in", amount: 10n * E18, phase: "burned", ...over },
    state,
  } as MoveItem)

describe("savingsMoveRow", () => {
  it.each([
    {
      name: "a move out, landed, before its vault is priced",
      item: moveItem(
        {
          direction: "out",
          amount: 5n * E18,
          quote: { conversionOut: (59n * E18) / 10n, expectedOut: 6n * E18 } as never,
        },
        { kind: "done" },
      ),
      prices: new Map(),
      row: {
        title: rowCopy.counterparty.main.out,
        amount: "+$5.90",
        move: "out",
        state: "done",
        savings: { title: rowCopy.counterparty.savings.out, amount: rowCopy.noFigure },
      },
    },
    {
      name: "a move in whose burn failed",
      item: moveItem({}, { kind: "failed" }),
      prices: PRICES,
      row: { label: moveCopy.failed, state: "failed", amount: "-$10.00" },
    },
    {
      name: "a move an old version left unfinished",
      item: moveItem({ phase: "migrated" }),
      prices: PRICES,
      row: { label: rowCopy.stranded, state: "stranded" },
    },
    {
      name: "a switch between two vaults, unsigned on both sides",
      item: moveItem({ direction: "out", amount: 3n * E18, intoHoldingId: STEAK }),
      prices: PRICES,
      row: {
        title: rowCopy.switched,
        amount: "$3.00",
        label: moveCopy.switching,
        move: "switch",
        savings: { title: rowCopy.switched, amount: "$3.00" },
      },
    },
  ])("words $name as the web's SavingsMoveRow does", ({ item, prices, row }) => {
    expect(savingsMoveRow(item, prices)).toMatchObject(row)
  })

  it("lists a move in the wallet's activity as the web words it on each side, with its burn on L2 and the burn's Operation", () => {
    const item = {
      ...moveItem({
        quote: { conversionOut: (95n * E18) / 10n, expectedOut: 10n * E18 } as never,
        withdrawalLocalId: "w9",
      }),
      burn: { l2TxHash: "0xb1", operationId: "op-9" } as never,
    }
    const url = (hash: string) => `https://explorer.test/tx/${hash}`
    expect(activityItems([item], url, undefined, undefined, undefined, PRICES)).toEqual([
      {
        id: "move:1",
        ts: 1,
        direction: "out",
        pending: true,
        kind: "savingsMove",
        title: fmt(rowCopy.toVault, { vault: USDS_VAULT }),
        amount: "-$10.00",
        label: moveCopy.movingIn,
        move: "in",
        state: "moving",
        savings: { title: USDS_VAULT, amount: "+$9.50" },
        vault: SKY,
        fee: { atomic: (E18 / 2n).toString(), decimals: 18 },
        burn: "w9",
        operationId: "op-9",
        tx: { hash: "0xb1", url: "https://explorer.test/tx/0xb1" },
      },
    ])
  })

  it("shows no badge once a move's money has landed", () => {
    expect(savingsMoveRow(moveItem({}, { kind: "done" }), PRICES)).not.toHaveProperty("label")
  })

  const NOW = 1_000_000_000
  const TIMING: SavingsMoveTiming = {
    grid: { l1GenesisTime: 0, slotDuration: 12 },
    releaseSeconds: () => 1800,
  }
  const proving = {
    ...moveItem({ startTime: NOW - 60_000 }),
    burn: { phase: "awaiting_proven", startTime: NOW - 60_000 } as never,
  }
  const WEB = "https://wallet.test"
  const dollars = (atomic: bigint) => ({ atomic: atomic.toString(), decimals: 18 })

  it.each([
    {
      name: "its vault, and the fee its quote left out of a move in",
      item: moveItem({ quote: { conversionOut: (95n * E18) / 10n } as never }),
      has: { vault: SKY, fee: dollars(E18 / 2n) },
      lacks: ["eta", "endedAt", "recovery"],
    },
    {
      name: "a switch's fee: the shares its route did not keep",
      item: moveItem({
        direction: "out",
        amount: 4n * E18,
        intoHoldingId: STEAK,
        quote: { conversionOut: 3n * E18, routed: 3n * E18 } as never,
      }),
      has: { vault: SKY, fee: dollars(E18) },
      lacks: [],
    },
    {
      name: "no fee until its vault is priced",
      item: moveItem({
        direction: "out",
        quote: { conversionOut: E18, expectedOut: E18 } as never,
      }),
      prices: new Map(),
      has: {},
      lacks: ["fee"],
    },
    {
      name: "when a landed move landed",
      item: moveItem({ phase: "claimed", endTime: NOW }, { kind: "done" }),
      has: { state: "done", endedAt: NOW },
      lacks: ["eta", "recovery"],
    },
    {
      name: "no end time for a move that failed",
      item: moveItem({ phase: "failed", endTime: NOW }, { kind: "failed" }),
      has: { state: "failed" },
      lacks: ["endedAt", "recovery"],
    },
    {
      name: "the web wallet, which recovers a move an old version left unfinished",
      item: moveItem({ phase: "migrated", endTime: NOW }),
      has: { state: "stranded", recovery: { url: WEB } },
      lacks: ["eta", "endedAt"],
    },
    {
      name: "no time left for a delayed move",
      item: { ...proving, state: { kind: "delayed", reason: "relayer" } as never },
      has: { state: "delayed" },
      lacks: ["eta"],
    },
  ])("carries what the web's move sheet shows: $name", ({ item, prices = PRICES, has, lacks }) => {
    const row = savingsMoveRow(item, prices, { timing: TIMING, now: NOW, webWallet: WEB })
    expect(row).toMatchObject(has)
    for (const key of lacks) expect(row).not.toHaveProperty(key)
  })

  it("words a moving move's time left as the web's row does, once the timing is read", () => {
    const eta = savingsMoveEta(proving.move, proving.burn, TIMING, NOW)
    expect(eta?.remaining).toBe(true)
    expect(savingsMoveRow(proving, PRICES, { timing: TIMING, now: NOW })).toMatchObject({
      state: "moving",
      eta: savingsEtaCopy(eta!),
    })
    expect(savingsMoveRow(proving, PRICES, { now: NOW })).not.toHaveProperty("eta")
  })
})

const WORDS: Record<string, HoldingWords> = {
  [SKY]: {
    rateName: "Sky Savings Rate",
    yieldFrom: "Sky",
    moveBack: "Any time",
    risk: "Low",
    provider: "Sky",
    terms: [{ label: "Sky terms", url: "https://sky.money/terms" }],
  },
}

/**
 * A line of `id` on the executor holding `shares` at `sharePrice`, read and priced, with no move
 * counted.
 */
function figures(
  id: string,
  over: { shares?: bigint; sharePrice?: bigint; rate?: bigint; exitOnly?: boolean } = {},
): SavingsLineFigures {
  const { shares = 0n, sharePrice = E18, rate, exitOnly = false } = over
  const read = price(id === SKY ? "USDS" : "USDC", sharePrice, rate)
  return {
    line: { id, exitOnly, holdingIds: [id], rail: "executor" } as never,
    price: { ...read, holding: { id } } as never,
    shares,
    position: {
      shares,
      value: (shares * sharePrice) / E18,
      sharePrice,
      readAt: 1,
      shareDecimals: 18,
      assetDecimals: 18,
      ...(rate !== undefined && { rate }),
    },
    ledger: { basis: shares, counted: shares > 0n ? 1 : 0, shares, excluded: [] },
  }
}

/** When the Session opened: a read at or before it was stored by an earlier session. */
const OPENED = 10
const SYNCED = { firstBalance: true, syncing: false, sessionStart: OPENED, movesRead: true }

/** The account's lines, each with shares read at `readAt`, this session by default. */
const line = (
  lines: readonly SavingsLineFigures[],
  hydrated = true,
  readAt = OPENED + 1,
): SavingsLine => ({
  lines,
  hydrated,
  sharesReadAt: new Map(
    lines.flatMap(({ line, shares }) => (shares === undefined ? [] : [[line.id, readAt] as const])),
  ),
})

const NOTHING_ON_ITS_WAY = { savings: 0n, savingsInto: new Map(), vaultSwapping: new Map() }

describe("selectSavingsView", () => {
  const held = line([
    figures(SKY, { shares: 100n * E18, sharePrice: (11n * E18) / 10n, rate: E18 / 20n }),
    figures(STEAK, { shares: 10n * E18, exitOnly: true }),
  ])

  const { line: sky, ledger } = figures(SKY)
  const stored = line(held.lines, true, OPENED)
  const STORED_FIGURE = { atomic: (120n * E18).toString(), decimals: 18 }

  it.each([
    {
      name: "hides Savings with no shares stored until the first balance is read",
      savings: line([{ line: sky, position: null, ledger }], false),
      firstBalance: false,
      has: { shown: false, complete: false },
    },
    {
      name: "shows Savings with no shares stored once the first balance is read",
      savings: line([{ line: sky, position: null, ledger }], false),
      firstBalance: true,
      has: { shown: true, complete: false },
    },
    {
      name: "hides Savings from an account with no line",
      savings: line([]),
      firstBalance: true,
      has: { shown: false },
    },
    {
      name: "shows the shares an earlier session stored while the app syncs, incomplete",
      savings: stored,
      firstBalance: false,
      has: { shown: true, complete: false, balance: STORED_FIGURE },
    },
    {
      name: "stays incomplete after the first balance until this session reads the shares",
      savings: stored,
      firstBalance: true,
      has: { shown: true, complete: false, balance: STORED_FIGURE },
    },
    {
      name: "shows stored shares with no figure until their price is read",
      savings: line([{ line: sky, shares: 100n * E18, position: null, ledger }], false, OPENED),
      firstBalance: false,
      has: { shown: true, complete: false },
      lacks: ["balance"],
    },
    {
      name: "shows a line stored beside one newly listed, with no figure until both are read",
      savings: line(
        [
          figures(SKY, { shares: 100n * E18 }),
          { line: figures(STEAK).line, position: null, ledger },
        ],
        false,
        OPENED,
      ),
      firstBalance: false,
      has: { shown: true, complete: false },
      lacks: ["balance"],
    },
    {
      name: "stays incomplete while one line's shares are only stored",
      savings: {
        ...held,
        sharesReadAt: new Map([
          [SKY, OPENED + 1],
          [STEAK, OPENED],
        ]),
      },
      firstBalance: true,
      has: { shown: true, complete: false, balance: STORED_FIGURE },
    },
    {
      name: "completes once this session reads every line's shares",
      savings: held,
      firstBalance: true,
      has: { shown: true, complete: true, balance: STORED_FIGURE },
    },
    {
      name: "shows the shares found so far while the boot sync runs, incomplete",
      savings: held,
      firstBalance: true,
      syncing: true,
      has: { complete: false, balance: STORED_FIGURE },
    },
    {
      name: "leaves out a zero while the boot sync runs, after a move is replayed",
      savings: line([{ ...figures(SKY), ledger: { ...ledger, counted: 1 } }]),
      firstBalance: true,
      syncing: true,
      has: {
        complete: false,
        lines: [expect.not.objectContaining({ balance: expect.anything() })],
      },
      lacks: ["balance", "earned"],
    },
  ])("$name", ({ savings, firstBalance, syncing = false, has, lacks = [] }) => {
    const read = { ...SYNCED, firstBalance, syncing }
    const view = selectSavingsView(savings, NOTHING_ON_ITS_WAY, read, WORDS)
    expect(view).toMatchObject(has)
    for (const key of lacks) expect(view).not.toHaveProperty(key)
  })

  it("leaves out a $0 until this session reads the moves back from the chain", () => {
    const empty = line([figures(SKY, { shares: 0n }), figures(STEAK, { shares: 0n })])
    const read = selectSavingsView(empty, NOTHING_ON_ITS_WAY, SYNCED, WORDS)
    expect(read).toMatchObject({ complete: true, balance: { atomic: "0" } })
    expect(read).not.toHaveProperty("rebuilding")
    const view = selectSavingsView(
      empty,
      NOTHING_ON_ITS_WAY,
      { ...SYNCED, movesRead: false },
      WORDS,
    )
    expect(view.rebuilding).toBe(true)
    expect(view).not.toHaveProperty("balance")
    for (const row of view.lines) expect(row).not.toHaveProperty("balance")
  })

  it("shows what is already read while the moves are read back", () => {
    const view = selectSavingsView(
      line([figures(SKY, { shares: 100n * E18 }), figures(STEAK, { shares: 0n })]),
      NOTHING_ON_ITS_WAY,
      { ...SYNCED, movesRead: false },
      WORDS,
    )
    expect(view).toMatchObject({
      rebuilding: true,
      balance: { atomic: (100n * E18).toString(), decimals: 18 },
    })
    expect(view.lines.map(({ id, balance }) => [id, !!balance])).toEqual([
      [SKY, true],
      [STEAK, false],
    ])
  })

  it("counts the money on its way into Savings in its balance, and what the shares earned", () => {
    const view = selectSavingsView(
      held,
      { ...NOTHING_ON_ITS_WAY, savings: 5n * E18 },
      SYNCED,
      WORDS,
    )
    expect(selectSavingsView(held, NOTHING_ON_ITS_WAY, SYNCED, WORDS)).not.toHaveProperty(
      "arriving",
    )
    expect(view).toMatchObject({
      complete: true,
      balance: { atomic: (125n * E18).toString(), decimals: 18 },
      arriving: { atomic: (5n * E18).toString(), decimals: 18 },
      earned: { atomic: (10n * E18).toString(), decimals: 18 },
      offered: (E18 / 20n).toString(),
    })
  })

  it("lists each vault in the profile's words, and takes money into a listed one only", () => {
    expect(selectSavingsView(held, NOTHING_ON_ITS_WAY, SYNCED, WORDS).lines).toEqual([
      {
        id: SKY,
        name: WORDS[SKY]!.rateName,
        provider: WORDS[SKY]!.provider,
        rate: (E18 / 20n).toString(),
        rateText: "5.0%",
        balance: { atomic: (110n * E18).toString(), decimals: 18 },
        symbol: "USDS",
        open: true,
        held: true,
        terms: WORDS[SKY]!.terms,
        yieldFrom: WORDS[SKY]!.yieldFrom,
        moveBack: WORDS[SKY]!.moveBack,
        risk: WORDS[SKY]!.risk,
      },
      {
        id: STEAK,
        name: "USDC",
        balance: { atomic: (10n * E18).toString(), decimals: 18 },
        symbol: "USDC",
        open: false,
        held: true,
        terms: [],
      },
    ])
  })

  it("marks a vault the profile calls new, and holds nothing of a vault with no shares", () => {
    const words = { ...WORDS, [STEAK]: { ...WORDS[SKY]!, rateName: "Steakhouse", new: true } }
    const [sky, steak] = selectSavingsView(
      line([figures(SKY), figures(STEAK, { shares: 10n * E18 })]),
      NOTHING_ON_ITS_WAY,
      SYNCED,
      words,
    ).lines
    expect(steak).toMatchObject({ isNew: true, held: true, open: true })
    expect(sky).not.toHaveProperty("isNew")
    expect(sky).not.toHaveProperty("held")
  })

  it("names how long a move confirmed now takes, once the timing is read", () => {
    const eta = etaPhrase(2400)
    expect(selectSavingsView(held, NOTHING_ON_ITS_WAY, SYNCED, WORDS)).not.toHaveProperty("moveEta")
    expect(selectSavingsView(held, NOTHING_ON_ITS_WAY, SYNCED, WORDS, eta).moveEta).toBe(eta)
  })

  it("words each rate as the web shows it, to the nearest tenth", () => {
    const rate = (475n * E18) / 10_000n
    const view = selectSavingsView(
      line([figures(SKY, { shares: 100n * E18, rate })]),
      NOTHING_ON_ITS_WAY,
      SYNCED,
      WORDS,
    )
    expect(view).toMatchObject({
      rate: rate.toString(),
      rateText: "4.8%",
      offered: rate.toString(),
      offeredText: "4.8%",
    })
    expect(view.lines[0]).toMatchObject({ rate: rate.toString(), rateText: "4.8%" })
  })

  it("sends no rate text while no rate is read", () => {
    const view = selectSavingsView(
      line([figures(SKY, { shares: 100n * E18 })]),
      NOTHING_ON_ITS_WAY,
      SYNCED,
      WORDS,
    )
    expect(view).not.toHaveProperty("rateText")
    expect(view).not.toHaveProperty("offeredText")
    expect(view.lines[0]).not.toHaveProperty("rateText")
  })

  it("lists no vault and no balance until every line is read", () => {
    const unread = { ...figures(SKY), shares: undefined, position: null }
    const view = selectSavingsView(line([unread], false), NOTHING_ON_ITS_WAY, SYNCED, WORDS)
    expect(view).toMatchObject({ complete: false, lines: [] })
    expect(view).not.toHaveProperty("balance")
  })

  describe("with no vault listed", () => {
    const UNLISTED = [SKY, STEAK]
    const readAt = (at: number): SavingsLine => ({
      ...line([], false),
      sharesReadAt: new Map(UNLISTED.map((id) => [id, at] as const)),
    })

    it("reads as $0 once this session reads the account's shares of each vault and it holds none", () => {
      const view = selectSavingsView(
        readAt(OPENED + 1),
        NOTHING_ON_ITS_WAY,
        SYNCED,
        WORDS,
        undefined,
        UNLISTED,
      )
      expect(view).toMatchObject({
        shown: false,
        complete: true,
        balance: { atomic: "0" },
        lines: [],
      })
    })

    it.each([
      ["the holdings are unread, or a vault is listed", readAt(OPENED + 1), undefined],
      ["this session has not read the shares", line([], false), UNLISTED],
      ["only an earlier session read the shares", readAt(OPENED), UNLISTED],
      [
        "this session read one vault's shares only",
        { ...readAt(OPENED), sharesReadAt: new Map([[SKY, OPENED + 1]]) },
        UNLISTED,
      ],
      ["the boot sync runs", readAt(OPENED + 1), UNLISTED, true],
    ])("keeps loading while %s", (_, savings, unlisted, syncing = false) => {
      const view = selectSavingsView(
        savings,
        NOTHING_ON_ITS_WAY,
        { ...SYNCED, syncing },
        WORDS,
        undefined,
        unlisted,
      )
      expect(view.complete).toBe(false)
      expect(view).not.toHaveProperty("balance")
    })
  })
})

describe("dropSavedWait", () => {
  it("runs a rebuild that failed as the app opens again, not when its wait ends", async () => {
    const backend = memoryBackend()
    /** How often the rebuild ran in one opening of the app, on the real runtime. */
    const opened = async (drop: boolean) => {
      const db = openDatabase(backend)
      const run = vi.fn(async () => {
        throw new Error("the chain's logs are refused")
      })
      const rebuild = task("replayMoves", {
        needs: {},
        every: "once",
        backoff: { baseMs: 60_000, maxMs: 3_600_000 },
        run,
      })
      if (drop) dropSavedWait(db, rebuild)
      const runtime = startRuntime([rebuild], {
        db,
        milestones: { after: async () => true, reached: () => false },
        visible: memoryStore(true).readonly,
        pace: createPace(),
        now: () => 0,
        sinceLoad: () => 0,
      })
      await new Promise((resolve) => setTimeout(resolve, 20))
      runtime.stop()
      return run.mock.calls.length
    }

    expect(await opened(true)).toBe(1)
    expect(await opened(false)).toBe(0)
    expect(await opened(true)).toBe(1)
  })
})

describe("movesLanded", () => {
  const CLAIMED_AT = 50
  const rebuilt = {
    replayedFrom: "0x1",
    direction: "in",
    holdingId: STEAK,
    phase: "depositSeen",
  } as const
  const claimed = { ...rebuilt, phase: "claimed", endTime: CLAIMED_AT } as const
  const readAt = (at: number, id = STEAK) => new Map([[id, at]])

  it.each([
    ["there are no moves", [], readAt(1), true],
    ["a rebuilt move into a vault is still landing", [rebuilt], readAt(60), false],
    ["its vault's shares are not read since its claim", [claimed], readAt(49), false],
    ["its vault's shares are read since its claim", [claimed], readAt(50), true],
    ["the deployment no longer has its vault", [claimed], new Map(), true],
    [
      "it was recovered to an Ethereum address",
      [{ ...claimed, phase: "recovered" }],
      readAt(1),
      true,
    ],
    [
      "a rebuilt move back to the wallet lands",
      [{ ...rebuilt, direction: "out" }],
      readAt(1),
      true,
    ],
    [
      "a rebuilt switch waits on the vault it lands in",
      [{ ...claimed, direction: "out", holdingId: STEAK, intoHoldingId: SKY }],
      new Map([...readAt(60), ...readAt(49, SKY)]),
      false,
    ],
    [
      "this phone's own move, which Savings counts, is landing",
      [{ ...rebuilt, replayedFrom: undefined }],
      readAt(1),
      true,
    ],
  ] as const)("%s", (_, moves, sharesReadAt, landed) => {
    expect(movesLanded(moves, sharesReadAt)).toBe(landed)
  })
})

describe("openSavings", () => {
  const NOW = 1_000_000_000
  const LATER = NOW + 3_600_000
  /** A release that takes half an hour for a burn landing before `LATER`, and ten minutes after. */
  const TIMING: SavingsMoveTiming = {
    grid: { l1GenesisTime: 0, slotDuration: 12 },
    releaseSeconds: (landedAt) => (landedAt * 1000 < LATER ? 1800 : 600),
  }

  it("names a move's time once the timing is read, and follows the clock", () => {
    const timing = memoryStore<QueryState<SavingsMoveTiming>>({
      status: "pending",
      refreshing: false,
    })
    const clock = memoryStore(NOW)
    const { view, close } = openSavings(
      { after: async () => true, sync: memoryStore({ syncing: false, progress: null }).readonly },
      memoryStore(line([figures(SKY, { shares: E18 })])).readonly,
      memoryStore({ main: 0n, ...NOTHING_ON_ITS_WAY }).readonly,
      WORDS,
      timing.readonly,
      clock.readonly,
      OPENED,
      memoryStore<readonly string[] | undefined>(undefined).readonly,
      memoryStore(true).readonly,
    )
    expect(view.get()).not.toHaveProperty("moveEta")
    timing.set({ status: "ready", value: TIMING, refreshing: false })
    const now = view.get().moveEta
    expect(now).toBe(etaPhrase(moveNowEta(TIMING, NOW)!.seconds))
    clock.set(LATER)
    expect(view.get().moveEta).toBe(etaPhrase(moveNowEta(TIMING, LATER)!.seconds))
    expect(view.get().moveEta).not.toBe(now)
    close()
  })

  it("keeps loading after a log-in on wiped data until the moves replayed", async () => {
    const milestones = createMilestones({
      catchUp: { status: memoryStore(true).readonly, begin: () => () => {} },
      sinceLoad: () => 0,
    })
    const savings = memoryStore(line([figures(SKY)]))
    const { view, close } = openSavings(
      milestones,
      savings.readonly,
      memoryStore({ main: 0n, ...NOTHING_ON_ITS_WAY }).readonly,
      WORDS,
      memoryStore<QueryState<SavingsMoveTiming>>({ status: "pending", refreshing: false }).readonly,
      memoryStore(NOW).readonly,
      OPENED,
      memoryStore<readonly string[] | undefined>(undefined).readonly,
      memoryStore(true).readonly,
    )
    milestones.mark("oldVersionsRead")
    milestones.mark("firstBalance")
    milestones.mark("depositsReplayed")
    await vi.waitFor(() => expect(view.get().shown).toBe(true))
    expect(view.get().complete).toBe(false)
    expect(view.get()).not.toHaveProperty("balance")

    savings.set(line([figures(SKY, { shares: 100n * E18 })]))
    milestones.mark("movesReplayed")
    expect(view.get()).toMatchObject({
      complete: true,
      balance: { atomic: (100n * E18).toString() },
    })
    close()
    milestones.stop()
  })

  it("keeps loading once the boot sync gave up, until the account's moves are read", () => {
    const movesRead = memoryStore(false)
    const { view, close } = openSavings(
      { after: async () => true, sync: memoryStore({ syncing: false, progress: null }).readonly },
      memoryStore(line([figures(STEAK, { shares: 0n })])).readonly,
      memoryStore({ main: 0n, ...NOTHING_ON_ITS_WAY }).readonly,
      WORDS,
      memoryStore<QueryState<SavingsMoveTiming>>({ status: "pending", refreshing: false }).readonly,
      memoryStore(NOW).readonly,
      OPENED,
      memoryStore<readonly string[] | undefined>(undefined).readonly,
      movesRead.readonly,
    )
    // Moves still open, since the shares are read.
    expect(view.get()).toMatchObject({ complete: true, rebuilding: true })
    expect(view.get()).not.toHaveProperty("balance")
    movesRead.set(true)
    expect(view.get()).toMatchObject({ complete: true, balance: { atomic: "0" } })
    expect(view.get()).not.toHaveProperty("rebuilding")
    close()
  })
})
