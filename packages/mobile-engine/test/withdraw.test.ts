import { WITHDRAW_RELAYER_TIP, WITHDRAWAL_FEES } from "@obsidion/core/constants"
import { WalletError } from "@obsidion/core/errors"
import {
  memoryStore,
  type L1AddressActivity,
  SWAP_QUOTE_MAX_AGE_MS,
  passThroughScreener,
  type QueryEntry,
  type QueryState,
  type QuotedOffer,
  type SwapKey,
  type SwapQuote,
  type WithdrawalRecord,
} from "@obsidion/front-core/headless"
import type { BridgeOutAnswer } from "@obsidion/wallet-features/flows/withdraw/bridgeOutQuote"
import { getAddress, type Address } from "viem"
import { afterEach, describe, expect, it, vi } from "vitest"
import { bridgedSession } from "../src/app/bridged"
import type { WithdrawCoin } from "../src/protocol"
import {
  ADDRESS_READ_WAIT_MS,
  arrivalCommit,
  ETHERFI_READ_WAIT_MS,
  fasterOfferView,
  parseProverTip,
  quoteWithdrawal,
  quoteWithdrawalArrival,
  reportedWithdrawal,
  withdrawalSwap,
  withdrawNetworks,
  type ArrivalRead,
  type EtherfiReads,
  type PayoutReads,
  type WithdrawQuoteDeps,
} from "../src/app/withdraw"
import { feeCap } from "./support/feeCap"

const PORTAL = getAddress(`0x${"0b".repeat(20)}`)
const PLAIN = getAddress(`0x${"0e".repeat(20)}`)
const MULTI_STEP = getAddress(`0x${"1e".repeat(20)}`)
const FEE_JAR = getAddress(`0x${"1f".repeat(20)}`)
const STABLECOIN = getAddress(`0x${"0f".repeat(20)}`)
const TO: Address = "0x8ba1f109551bD432803012645Ac136ddd64DBA72"
const TO_LOWER = TO.toLowerCase() as Address
const EXECUTORS: Record<Address, { address: Address; fee: bigint; portal: Address }> = {
  [STABLECOIN]: { address: STABLECOIN, fee: 25_000n, portal: PORTAL },
}

const MAINNET_DAI: Address = "0x6B175474E89094C44Da98b954EedeAC495271d0F"
const TESTNET_DAI = getAddress(`0x${"0d".repeat(20)}`)
const CASH = getAddress(`0x${"ca".repeat(20)}`)
const SAVED = getAddress(`0x${"5a".repeat(20)}`)

/** A page query entry that answers each read with `read`. */
const answering = <T>(read: () => Promise<T>) => ({ read } as unknown as QueryEntry<T>)

/** ether.fi knows `CASH` alone, and the book saves `SAVED` as an ether.fi Cash address. */
const etherfi: EtherfiReads = {
  book: {
    all: async () =>
      [
        {
          addressKind: "ethereum-l1",
          address: SAVED.toLowerCase(),
          l1Wallet: { provider: "etherfi" },
        },
      ] as never,
  },
  etherfiVerdict: (address) =>
    answering(async () => ({ kind: address === CASH ? "confirmed" : "rejected" })),
}

/** An address's L1 reads that fail. */
const unread = () => answering<L1AddressActivity>(() => Promise.reject(new Error("read the L1")))

/** What the `MultiStepExecutor` takes from each withdrawal of the DAI bridge. */
const PROTOCOL_FEE = WITHDRAWAL_FEES.dai!

/** A DAI deployment's reads, whose burns its `MultiStepExecutor` pays out. */
const multiStep = {
  multiStepExecutor: async () => ({ address: MULTI_STEP, adapters: {} }),
  withdrawalExecutorAt: () => {
    throw new Error("read the stablecoin withdrawal executor")
  },
}
const MULTI_STEP_TUPLE = { bridgeKey: "dai", feeJar: FEE_JAR, portal: PORTAL, token: TESTNET_DAI }

/**
 * A deployment without a `MultiStepExecutor`, whose stablecoin executor pays, on `token`, and
 * `records` sent before. `activity` answers an address's L1 reads.
 */
function deps(
  records: Partial<WithdrawalRecord>[] = [],
  token = TESTNET_DAI,
  reads = etherfi,
  activity?: WithdrawQuoteDeps["activity"],
): WithdrawQuoteDeps {
  return {
    chain: {
      multiStepExecutor: async () => undefined,
      withdrawalExecutorAt: (address: Address) => ({ read: async () => EXECUTORS[address] }),
      oxideTuple: {
        read: async () => ({
          chainId: "1",
          plainWithdrawalExecutor: PLAIN,
          stablecoinWithdrawalExecutor: STABLECOIN,
          portal: PORTAL,
          token,
        }),
      },
    } as never,
    withdrawals: memoryStore({ records: records as WithdrawalRecord[], hydrated: true }).readonly,
    etherfi: reads,
    bridge: {} as never,
    activity: activity ?? unread,
  }
}

const unreachable: WithdrawQuoteDeps = {
  chain: { oxideTuple: { read: () => Promise.reject(new Error("read the chain")) } } as never,
  withdrawals: memoryStore({ records: [], hydrated: true }).readonly,
  etherfi: {
    book: { all: () => Promise.reject(new Error("read the book")) },
    etherfiVerdict: () => answering(() => Promise.reject(new Error("read ether.fi"))),
  },
  bridge: {} as never,
  activity: unread,
}

/** ether.fi's read fails, and the book fails to read. */
const unanswered: EtherfiReads = {
  book: { all: () => Promise.reject(new Error("the book failed to read")) },
  etherfiVerdict: () => answering(() => Promise.reject(new Error("both RPCs failed"))),
}

afterEach(() => {
  vi.useRealTimers()
})

describe("quoteWithdrawal", () => {
  it.each([
    ["a mixed-case address whose checksum is wrong", "0x8ba1f109551bd432803012645Ac136ddd64DBA72"],
    ["an address one byte short", "0x8ba1f109551bD432803012645Ac136ddd64DBA"],
    ["text that is not hex", "ledger.eth"],
  ])("refuses %s without reading the chain", async (_, address) => {
    await expect(quoteWithdrawal(unreachable, { address })).resolves.toEqual({ valid: false })
  })

  it.each([TO, TO_LOWER])(
    "quotes %s at the stablecoin executor's fee plus the relayer's tip",
    async (address) => {
      expect(await quoteWithdrawal(deps(), { address })).toEqual({
        valid: true,
        fee: (25_000n + WITHDRAW_RELAYER_TIP).toString(),
        firstTime: true,
        coins: ["DAI"],
      })
    },
  )

  it("quotes the protocol fee plus the relayer's tip where the MultiStepExecutor pays", async () => {
    const chain = { ...multiStep, oxideTuple: { read: async () => MULTI_STEP_TUPLE } } as never
    expect(await quoteWithdrawal({ ...deps(), chain }, { address: TO })).toMatchObject({
      fee: (PROTOCOL_FEE + WITHDRAW_RELAYER_TIP).toString(),
    })
  })

  it.each<[string, boolean, Partial<WithdrawalRecord>[]]>([
    ["nothing sent before", true, []],
    ["a withdrawal to the address", false, [{ recipient: TO_LOWER, phase: "done" }]],
    ["only a failed withdrawal to it", true, [{ recipient: TO, phase: "failed" }]],
    [
      "only a registration burn to it",
      true,
      [{ recipient: TO, phase: "done", intent: {} as never }],
    ],
    ["a withdrawal to another address", true, [{ recipient: PLAIN, phase: "done" }]],
  ])("with %s, the quote's first time is %s", async (_, firstTime, records) => {
    expect(await quoteWithdrawal(deps(records), { address: TO })).toMatchObject({ firstTime })
  })

  it.each<[string, Address, Address, EtherfiReads, object]>([
    ["a deployment that swaps nothing", TESTNET_DAI, TO, etherfi, { coins: ["DAI"] }],
    [
      "a deployment that swaps nothing, to an ether.fi Cash address",
      TESTNET_DAI,
      CASH,
      etherfi,
      { coins: [], etherfi: true },
    ],
    ["mainnet DAI's deployment", MAINNET_DAI, TO, etherfi, { coins: ["DAI", "USDC", "USDT"] }],
    [
      "mainnet DAI's deployment, to an address ether.fi says is Cash",
      MAINNET_DAI,
      CASH,
      etherfi,
      { coins: ["USDC", "USDT"], etherfi: true },
    ],
    [
      "mainnet DAI's deployment, to a saved ether.fi Cash address ether.fi fails to answer for",
      MAINNET_DAI,
      SAVED,
      { ...etherfi, etherfiVerdict: unanswered.etherfiVerdict },
      { coins: ["USDC", "USDT"], etherfi: true },
    ],
    [
      "mainnet DAI's deployment, when neither the book nor ether.fi answers",
      MAINNET_DAI,
      CASH,
      unanswered,
      { coins: ["DAI", "USDC", "USDT"] },
    ],
  ])("offers the coins on %s", async (_, token, address, reads, offer) => {
    const quote = await quoteWithdrawal(deps([], token, reads), { address })
    expect(quote).toMatchObject(offer)
    expect("etherfi" in quote).toBe("etherfi" in offer)
  })

  it("takes an address ether.fi answers for too late as not ether.fi's", async () => {
    vi.useFakeTimers()
    const late = { ...etherfi, etherfiVerdict: () => answering(() => new Promise<never>(() => {})) }
    const quote = quoteWithdrawal(deps([], MAINNET_DAI, late), { address: CASH })
    await vi.advanceTimersByTimeAsync(ETHERFI_READ_WAIT_MS)
    const answered = await quote
    expect(answered).toMatchObject({ coins: ["DAI", "USDC", "USDT"] })
    expect("etherfi" in answered).toBe(false)
  })

  const reads = (activity: L1AddressActivity) => () => answering(async () => activity)
  it.each<[string, Address, WithdrawQuoteDeps["activity"], object | undefined]>([
    [
      "a fresh address",
      TO,
      reads({ code: false, nonce: 0, balance: 0n }),
      { hasEth: false, limit: `5000${"0".repeat(18)}` },
    ],
    [
      "a used address with no ETH",
      TO,
      reads({ code: false, nonce: 3, balance: 0n }),
      { hasEth: false },
    ],
    [
      "an address whose nonce read failed",
      TO,
      reads({ code: false, balance: 0n }),
      { hasEth: false },
    ],
    [
      "an address that holds ETH",
      TO,
      reads({ code: false, nonce: 3, balance: 1n }),
      { hasEth: true },
    ],
    ["a contract", TO, reads({ code: true, nonce: 1, balance: 0n }), undefined],
    ["an address whose code read failed", TO, reads({ nonce: 0, balance: 0n }), undefined],
    ["an address whose balance read failed", TO, reads({ code: false, nonce: 0 }), undefined],
    ["an address whose reads all failed", TO, unread, undefined],
    ["an ether.fi Cash address", CASH, reads({ code: false, nonce: 0, balance: 0n }), undefined],
  ])(
    "on a deployment that pays a gas share, offers %s ETH for gas: %o",
    async (_, address, activity, gas) => {
      const quote = await quoteWithdrawal(deps([], MAINNET_DAI, etherfi, activity), { address })
      expect(quote).toMatchObject({ valid: true, ...(gas && { gas }) })
      expect("gas" in quote).toBe(!!gas)
    },
  )

  it.each<[string, Address, WithdrawQuoteDeps["activity"], boolean]>([
    ["no ETH and no sent transaction", TO, reads({ code: false, nonce: 0, balance: 0n }), true],
    ["a sent transaction", TO, reads({ code: false, nonce: 3, balance: 0n }), false],
    ["ETH", TO, reads({ code: false, nonce: 0, balance: 1n }), false],
    ["code", TO, reads({ code: true, nonce: 0, balance: 0n }), false],
    ["a failed nonce read", TO, reads({ code: false, balance: 0n }), false],
    ["an ether.fi Cash account", CASH, reads({ code: false, nonce: 0, balance: 0n }), false],
  ])(
    "tells an unused address with or without a gas share: %s",
    async (_, address, activity, unused) => {
      const mainnet = deps([], MAINNET_DAI, etherfi, activity)
      const testnet = deps([], TESTNET_DAI, etherfi, activity)
      for (const on of [mainnet, testnet])
        expect("unused" in (await quoteWithdrawal(on, { address }))).toBe(unused)
      expect("gas" in (await quoteWithdrawal(testnet, { address }))).toBe(false)
    },
  )

  it("offers no ETH for gas when the address answers too late", async () => {
    vi.useFakeTimers()
    const late = () => answering<L1AddressActivity>(() => new Promise<never>(() => {}))
    const quote = quoteWithdrawal(deps([], MAINNET_DAI, etherfi, late), { address: TO })
    await vi.advanceTimersByTimeAsync(Math.max(ADDRESS_READ_WAIT_MS, ETHERFI_READ_WAIT_MS))
    expect("gas" in (await quote)).toBe(false)
  })
})

const PRICE = { relayerTip: 7n, amountOut: 24_870_000n, decimals: 6, floorAtomic: 25_000n }
const BURN = 25n * 10n ** 18n
/** A price for `BURN` alone, as the fee leaves nothing of a smaller burn. */
const priced = async (_: Address, amount: bigint) => (amount === BURN ? PRICE : undefined)
const noPrice = () => Promise.reject(new Error("read a price"))

describe("withdrawalSwap", () => {
  const offering =
    (...coins: WithdrawCoin[]): PayoutReads["coins"] =>
    async () =>
      coins

  it.each([
    ["DAI", undefined],
    ["USDC", PRICE],
    ["USDT", PRICE],
  ] as const)("commits a withdrawal arriving as %s to %o", async (coin, commit) => {
    // DAI reads no price: it goes as the account holds it.
    const reads = {
      arrival: coin === "DAI" ? noPrice : priced,
      coins: offering("DAI", "USDC", "USDT"),
    }
    expect(await withdrawalSwap(reads, TO, BURN, coin)).toEqual(commit)
  })

  it.each<[string, WithdrawCoin[], WithdrawCoin]>([
    ["USDC where the deployment pays DAI alone", ["DAI"], "USDC"],
    ["DAI to a saved ether.fi Cash address", ["USDC", "USDT"], "DAI"],
  ])("refuses %s before reading a price", async (_, offered, coin) => {
    const reads = { arrival: noPrice, coins: offering(...offered) }
    await expect(withdrawalSwap(reads, TO, BURN, coin)).rejects.toMatchObject({
      code: "invariant",
    })
  })

  it("commits DAI with a gas share to a swap of the amount and the share", async () => {
    const asked: unknown[][] = []
    const reads = {
      arrival: async (...args: Parameters<ArrivalRead>) => {
        asked.push(args)
        return PRICE
      },
      coins: offering("DAI"),
    }
    const gas = 10n ** 18n
    expect(await withdrawalSwap(reads, TO, BURN, "DAI", 0n, gas)).toEqual(PRICE)
    expect(asked).toEqual([[TO, BURN + gas, "DAI", 0n, gas]])
  })

  it("refuses a swap the fee leaves nothing of, before any burn", async () => {
    const reads = { arrival: priced, coins: offering("DAI", "USDC") }
    await expect(withdrawalSwap(reads, TO, 1n, "USDC")).rejects.toMatchObject({
      code: "withdraw.swapFeeUnavailable",
    })
  })

  it("prices a swapped payout at the fast exit's tip", async () => {
    const reads: PayoutReads = {
      arrival: async (_recipient, _amount, _coin, tip = 0n) => ({
        ...PRICE,
        amountOut: PRICE.amountOut - tip,
      }),
      coins: offering("DAI", "USDC"),
      etherfi: async () => false,
    }
    expect(await withdrawalSwap(reads, TO, BURN, "USDC", 750_000n)).toEqual({
      ...PRICE,
      amountOut: PRICE.amountOut - 750_000n,
    })
  })
})

describe("quoteWithdrawalArrival", () => {
  it.each([
    ["the price and its fee", BURN, { atomic: "24870000", decimals: 6, fee: "25000" }],
    ["nothing when the fee leaves nothing to swap", 1n, null],
  ])("shows %s", async (_, amount, shown) => {
    expect(
      await quoteWithdrawalArrival(priced, { address: TO_LOWER, coin: "USDC" }, amount),
    ).toEqual(shown)
  })

  it("refuses an address that fails its checksum without reading a price", async () => {
    const ask = { address: "0x8ba1f109551bd432803012645Ac136ddd64DBA72", coin: "USDT" as const }
    await expect(quoteWithdrawalArrival(noPrice, ask, BURN)).rejects.toMatchObject({
      code: "invariant",
    })
  })

  it("prices a gas share on top of the amount", async () => {
    const asked: unknown[][] = []
    const reader: ArrivalRead = async (...args) => {
      asked.push(args)
      return PRICE
    }
    const gas = 5n * 10n ** 18n
    const ask = { address: TO, coin: "DAI" as const, gas: gas.toString() }
    expect(await quoteWithdrawalArrival(reader, ask, BURN)).toEqual({
      atomic: PRICE.amountOut.toString(),
      decimals: 6,
      fee: "25000",
    })
    expect(asked).toEqual([[TO, BURN + gas, "DAI", 0n, gas]])
  })

  it("shows what lands after the fast exit's tip", async () => {
    const reader = async (_: Address, __: bigint, ___: WithdrawCoin, tip = 0n) => ({
      ...PRICE,
      amountOut: PRICE.amountOut - tip,
      floorAtomic: PRICE.floorAtomic + tip,
    })
    const ask = { address: TO, coin: "USDC" as const, proverTip: "500" }
    expect(await quoteWithdrawalArrival(reader, ask, BURN)).toEqual({
      atomic: (PRICE.amountOut - 500n).toString(),
      decimals: 6,
      fee: "25500",
    })
  })
})

describe("arrivalCommit", () => {
  const fee = { swapRelayerTip: 7n, floorAtomic: 25_000n } as SwapQuote["fee"]
  const keys: SwapKey[] = []
  /** The page's quotes: an estimate for `BURN` alone, as the fee leaves nothing of a smaller burn. */
  const swapQuote = (key: SwapKey) => {
    keys.push(key)
    return answering<SwapQuote>(async () =>
      key.amountAtomic === BURN
        ? { fee, estimate: { amountOut: PRICE.amountOut, decimals: PRICE.decimals } }
        : { fee },
    )
  }

  it.each([
    ["the estimate with its swap's relayer tip and whole fee", BURN, PRICE],
    ["nothing when the fee leaves nothing to swap", 1n, undefined],
  ])("commits to %s", async (_, amount, commit) => {
    expect(await arrivalCommit(swapQuote, TO, amount, "USDC")).toEqual(commit)
  })

  it("commits to the quote priced at the fast exit's tip", async () => {
    const tipped = (key: SwapKey) =>
      answering<SwapQuote>(async () => ({
        fee,
        estimate: { amountOut: PRICE.amountOut - (key.proverTip ?? 0n), decimals: PRICE.decimals },
      }))
    expect(await arrivalCommit(tipped, TO, BURN, "USDC", 123_456n)).toEqual({
      ...PRICE,
      amountOut: PRICE.amountOut - 123_456n,
    })
  })
})

describe("parseProverTip", () => {
  it("parses absent, blank, and non-negative decimal base units", () => {
    expect(parseProverTip(undefined)).toBe(0n)
    expect(parseProverTip("")).toBe(0n)
    expect(parseProverTip("0")).toBe(0n)
    expect(parseProverTip("500000000000000000")).toBe(500_000_000_000_000_000n)
  })

  it.each(["-1", "1.5", "0x10", "abc", " 5 "])("refuses %s as an invariant", (bad) => {
    expect(() => parseProverTip(bad)).toThrowError()
  })
})

describe("fasterOfferView", () => {
  const OFFER = {
    proverTip: 500_000_000_000_000_000n,
    standardEtaSeconds: 2_400,
    tippedEtaSeconds: 180,
    worstSpeedupSeconds: 1_800,
    measured: true,
  }

  it("maps pending, live, settled, unavailable, and expired quotes into WithdrawSpeedOffer", () => {
    const query = memoryStore<QueryState<QuotedOffer>>({ status: "pending", refreshing: false })
    const seconds = memoryStore(10_000)
    const view = fasterOfferView(query.readonly, seconds.readonly)

    expect(view.get()).toEqual({ loading: true })

    query.set({
      status: "ready",
      refreshing: false,
      value: { offer: OFFER, eta: { standardSeconds: 2_400 }, quotedAt: 10_000 },
    })
    expect(view.get()).toEqual({
      loading: false,
      standardEtaSeconds: 2_400,
      faster: {
        proverTip: "500000000000000000",
        etaSeconds: 180,
        settled: false,
      },
    })

    query.set({
      status: "ready",
      refreshing: false,
      value: {
        offer: { ...OFFER, worstSpeedupSeconds: 30 },
        eta: { standardSeconds: 200 },
        quotedAt: 10_000,
      },
    })
    expect(view.get()).toMatchObject({ loading: false, faster: { settled: true } })

    query.set({
      status: "ready",
      refreshing: false,
      value: { eta: { standardSeconds: 2_400 }, quotedAt: 10_000 },
    })
    expect(view.get()).toEqual({ loading: false, standardEtaSeconds: 2_400 })

    // Once the quote ages past SWAP_QUOTE_MAX_AGE_MS it drops back to loading.
    seconds.set(10_000 + SWAP_QUOTE_MAX_AGE_MS)
    expect(view.get()).toEqual({ loading: true })
  })
})

describe("reportedWithdrawal", () => {
  /** A $25 burn the send left at `phase`. */
  const burn = (phase: WithdrawalRecord["phase"]) =>
    ({ phase, rawAmount: "25000000", tokenDecimals: 6 } as WithdrawalRecord)
  /** The events the page sends, on a clock each send moves by `tookMs`. */
  const reporting = (tookMs: number) => {
    const sent: [string, unknown][] = []
    let at = 1_000
    const telemetry = { event: (name: string, props?: object) => void sent.push([name, props]) }
    const send = (record: WithdrawalRecord) => () => {
      at += tookMs
      return Promise.resolve(record)
    }
    return { telemetry, now: () => at, send, sent }
  }

  it.each([
    { phase: "l2_mined", durationMs: 4_000 },
    // Sent with its receipt pending: only a mined burn's duration spans the confirm to the mine.
    { phase: "submitting", durationMs: undefined },
  ] as const)(
    "sends the web's confirm, then its submit with its amount range, for a burn left $phase",
    async ({ phase, durationMs }) => {
      const { telemetry, now, send, sent } = reporting(4_000)
      await reportedWithdrawal(telemetry, now, send(burn(phase)))
      expect(sent).toEqual([
        ["withdraw_confirmed", undefined],
        ["withdraw_submitted", { duration_ms: durationMs, amount_bucket: "<50" }],
      ])
    },
  )

  it.each([
    {
      breaks: "the telemetry",
      rawAmount: "25000000",
      telemetryThrows: true,
      attempted: ["withdraw_confirmed", "withdraw_submitted"],
    },
    {
      breaks: "an unreadable amount",
      rawAmount: "not a number",
      telemetryThrows: false,
      attempted: ["withdraw_confirmed"],
    },
  ])(
    "returns the sent burn when $breaks throws, so the withdrawal never reads as failed",
    async ({ rawAmount, telemetryThrows, attempted }) => {
      const { telemetry, now, send, sent } = reporting(0)
      const reporter = telemetryThrows
        ? {
            event: (name: string, props?: object) => {
              telemetry.event(name, props)
              throw new Error("telemetry broke")
            },
          }
        : telemetry
      const burned = { ...burn("l2_mined"), rawAmount }
      expect(await reportedWithdrawal(reporter, now, send(burned))).toBe(burned)
      expect(sent.map(([name]) => name)).toEqual(attempted)
    },
  )

  it("sends no submit for a withdrawal that failed or was cancelled before its burn", async () => {
    const { telemetry, now, sent } = reporting(0)
    const failed = reportedWithdrawal(telemetry, now, () => Promise.reject(new Error("refused")))
    await expect(failed).rejects.toThrow("refused")
    expect(sent).toEqual([["withdraw_confirmed", undefined]])
  })

  it("records the burn duration only for a mined burn, and ignores a recording failure", async () => {
    const { telemetry, now, send } = reporting(4_000)
    const recorded: number[] = []
    await reportedWithdrawal(telemetry, now, send(burn("submitting")), async (ms) => {
      recorded.push(ms)
    })
    expect(recorded).toEqual([])

    const mined = burn("l2_mined")
    expect(
      await reportedWithdrawal(telemetry, now, send(mined), async (ms) => {
        recorded.push(ms)
        throw new Error("disk full")
      }),
    ).toBe(mined)
    expect(recorded).toEqual([4_000])
  })
})

const NO_OPERATIONS = memoryStore({ records: [], loaded: true, failed: false }).readonly
const ADDRESS = "0x000000000000000000000000000000000000dEaD"
const BASE = 8453
const POLYGON = 137

/** What the person reviewed: $9.50 lands. */
const REVIEWED: BridgeOutAnswer = { quote: { minReceived: 9_500_000n } } as never

/**
 * A page whose Across lands on Base and Polygon. It answers `answer`, except that a send's ask
 * answers the reviewed quote until it is refreshed.
 */
const page = (
  answer: (ask: { amount: bigint; chainId: number; proverTip: bigint }) => BridgeOutAnswer,
  sending = false,
  reads = etherfi,
) => {
  const refreshed: unknown[] = []
  const asked: { amount: bigint; chainId: number; token: string }[] = []
  const deps = {
    chain: {
      ...multiStep,
      oxideTuple: { read: async () => ({ ...MULTI_STEP_TUPLE, l2Token: "0xl2" }) },
    },
    withdrawals: { get: () => ({ records: [] }) },
    etherfi: reads,
    bridge: {
      bridgeOutRoutes: () => ({
        read: async () => [
          {
            provider: "across",
            l2Token: "0xl2",
            chain: { chainId: BASE, name: "Base" },
            tokens: [{ symbol: "USDT", label: "USDT0" }, { symbol: "USDC" }],
          },
          {
            provider: "across",
            l2Token: "0xl2",
            chain: { chainId: POLYGON, name: "Polygon" },
            tokens: [{ symbol: "USDC" }],
          },
        ],
      }),
      bridgeOutQuote: (ask: {
        amount: bigint
        chainId: number
        token: string
        proverTip: bigint
      }) => ({
        read: async () => {
          asked.push(ask)
          return ask.amount && !refreshed.length && sending ? REVIEWED : answer(ask)
        },
        refresh: () => refreshed.push(ask),
      }),
    },
  } as unknown as WithdrawQuoteDeps
  return { deps, refreshed, asked }
}

/** The protocol fee and the relayer tip, which every bridge quote names as its own fee. */
const OWN_FEE = PROTOCOL_FEE + WITHDRAW_RELAYER_TIP

describe("a withdrawal to another chain", () => {
  it("lists the chains with their coins, USDC first, under the names they go by there", async () => {
    const { deps } = page(() => ({ quote: { minReceived: 0n } } as never))
    expect(await withdrawNetworks(deps)).toEqual([
      {
        chainId: BASE,
        name: "Base",
        coins: [
          { symbol: "USDC", label: "USDC" },
          { symbol: "USDT", label: "USDT0" },
        ],
      },
      { chainId: POLYGON, name: "Polygon", coins: [{ symbol: "USDC", label: "USDC" }] },
    ])
  })

  it("prices the coin picked, named as the chain names it", async () => {
    const { deps, asked } = page(() => ({ quote: { minReceived: 9_500_000n } } as never))
    const quote = await quoteWithdrawal(deps, {
      address: ADDRESS,
      chainId: BASE,
      amount: "10",
      coin: "USDT",
    })
    expect(asked.map((ask) => ask.token)).toEqual(["USDT"])
    expect(quote).toMatchObject({ lands: { atomic: "9500000", symbol: "USDT0" } })
  })

  it("refuses a coin the chain does not land", async () => {
    const { deps, asked } = page(() => ({ quote: { minReceived: 9_500_000n } } as never))
    const to = { address: ADDRESS, chainId: POLYGON, amount: "10", coin: "USDT" as const }
    await expect(quoteWithdrawal(deps, to)).rejects.toMatchObject({ code: "invariant" })
    expect(asked).toEqual([])
  })

  it("prices the amount: the fee is all that does not land", async () => {
    const { deps } = page(() => ({ quote: { minReceived: 9_500_000n } } as never))
    expect(await quoteWithdrawal(deps, { address: ADDRESS, chainId: BASE, amount: "10" })).toEqual({
      valid: true,
      firstTime: true,
      ownFee: OWN_FEE.toString(),
      fee: "500000000000000000",
      lands: { atomic: "9500000", decimals: 6, symbol: "USDC" },
    })
  })

  it("names the least amount the bridge takes, and waits for an amount before pricing", async () => {
    const { deps } = page(() => ({ below: true, floor: 3n }))
    const to = { address: ADDRESS, chainId: BASE }
    const known = { valid: true, firstTime: true, ownFee: OWN_FEE.toString() }
    expect(await quoteWithdrawal(deps, { ...to, amount: "1" })).toEqual({ ...known, minimum: "3" })
    expect(await quoteWithdrawal(deps, to)).toEqual(known)
  })

  it("probes above the fixed fee when the typed amount does not cover it", async () => {
    const fixedFee = PROTOCOL_FEE + WITHDRAW_RELAYER_TIP
    const { deps, asked } = page(
      () =>
        ({
          quote: {
            withdrawalFee: PROTOCOL_FEE,
            withdrawalRelayerTip: WITHDRAW_RELAYER_TIP,
            proverTip: 0n,
            tip: { relayerTip: 500_000_000_000_000_000n },
            acrossFee: 250_000n,
            minReceived: 99_000_000n,
          },
        } as never),
    )
    const quote = await quoteWithdrawal(deps, {
      address: ADDRESS,
      chainId: BASE,
      amount: "0.000000000000000001",
    })
    const expectedMinimum = fixedFee + 500_000_000_000_000_000n + 250_000n * 10n ** 12n
    expect(asked).toHaveLength(1)
    expect(asked[0]!.amount).toBe(fixedFee + 100n * 10n ** 18n)
    expect(quote).toEqual({
      valid: true,
      firstTime: true,
      ownFee: OWN_FEE.toString(),
      minimum: expectedMinimum.toString(),
    })
  })

  it("counts a fast exit's tip in the least amount it names", async () => {
    const tip = 2n * 10n ** 18n
    const { deps } = page(
      (ask) =>
        ({
          quote: {
            withdrawalFee: PROTOCOL_FEE,
            withdrawalRelayerTip: WITHDRAW_RELAYER_TIP,
            proverTip: ask.proverTip,
            tip: { relayerTip: 1n },
            acrossFee: 0n,
            minReceived: 99_000_000n,
          },
        } as never),
    )
    // Two DAI is under the fixed fee and the tip, so the quote probes for the least.
    const quote = await quoteWithdrawal(deps, {
      address: ADDRESS,
      chainId: BASE,
      amount: "2",
      proverTip: tip.toString(),
    })
    expect(quote).toMatchObject({ minimum: (OWN_FEE + tip + 1n).toString() })
  })

  it("probes for the least when Across refuses the amount, counting Across's least deposit", async () => {
    const fixedFee = PROTOCOL_FEE + WITHDRAW_RELAYER_TIP
    const probeAmount = fixedFee + 100n * 10n ** 18n
    const { deps, asked } = page((ask) => {
      if (ask.amount !== probeAmount) throw new WalletError("bridge.belowFee", "too low")
      return {
        quote: {
          withdrawalFee: PROTOCOL_FEE,
          withdrawalRelayerTip: WITHDRAW_RELAYER_TIP,
          proverTip: 0n,
          tip: { relayerTip: 1n },
          acrossFee: 10_000n,
          minDeposit: 500_200n,
          minReceived: 99_000_000n,
        },
      } as never
    })
    const quote = await quoteWithdrawal(deps, { address: ADDRESS, chainId: BASE, amount: "1" })
    expect(asked.map((ask) => ask.amount)).toEqual([10n ** 18n, probeAmount])
    expect(quote).toEqual({
      valid: true,
      firstTime: true,
      ownFee: OWN_FEE.toString(),
      minimum: (fixedFee + 1n + 500_200n * 10n ** 12n).toString(),
    })
  })

  it("marks an ether.fi Cash address unsupported off its top-up chains without quoting Across", async () => {
    const { deps, asked } = page(() => ({ quote: { minReceived: 9_500_000n } } as never))
    expect(await quoteWithdrawal(deps, { address: CASH, chainId: POLYGON, amount: "10" })).toEqual({
      valid: true,
      firstTime: true,
      etherfi: true,
      unsupported: true,
    })
    expect(await quoteWithdrawal(deps, { address: SAVED, chainId: POLYGON })).toEqual({
      valid: true,
      firstTime: true,
      etherfi: true,
      unsupported: true,
    })
    expect(asked).toEqual([])
    expect(await quoteWithdrawal(deps, { address: CASH, chainId: BASE, amount: "10" })).toEqual({
      valid: true,
      firstTime: true,
      etherfi: true,
      ownFee: OWN_FEE.toString(),
      fee: "500000000000000000",
      lands: { atomic: "9500000", decimals: 6, symbol: "USDC" },
    })
  })
})

describe("sending a withdrawal to another chain", () => {
  const send = (
    answer: () => BridgeOutAnswer,
    lands?: string,
    {
      chainId = BASE,
      address = ADDRESS,
      isCash = false,
      coin,
      proverTip,
      gas,
    }: {
      chainId?: number
      address?: string
      isCash?: boolean
      coin?: WithdrawCoin
      proverTip?: string
      gas?: string
    } = {},
  ) => {
    const { deps, refreshed } = page(answer, true)
    const { payments } = bridgedSession(
      {
        page: { ...deps, platform: { telemetry: { event: () => {} } }, now: () => 0 },
        operations: { view: NO_OPERATIONS },
      } as never,
      {
        prepare: async () => {},
        feesTooHigh: feeCap(false),
        tag: "ada",
        networkId: "1",
        screener: passThroughScreener,
        decimals: 18,
        book: { upsertL1WalletContact: async () => ({} as never) },
        madeLink: () => undefined,
        payout: { arrival: noPrice, coins: async () => ["DAI"], etherfi: async () => isCash },
        investLine: () => undefined,
      },
    )
    const sent = payments.withdraw.run(
      {
        amount: "10",
        address,
        chainId,
        ...(coin && { coin }),
        ...(proverTip && { proverTip }),
        ...(gas && { gas }),
        ...(lands !== undefined && { lands }),
      },
      () => {},
    )
    return { sent, refreshed, about: payments.withdraw.about! }
  }

  it("counts a gas share in what the withdrawal spends", async () => {
    // A gas share off Ethereum is refused, so the send settles before it prices anything.
    const { sent, about } = send(() => ({ quote: { minReceived: 9_500_000n } } as never), "1", {
      gas: "1",
    })
    await expect(sent).rejects.toMatchObject({ code: "invariant" })
    expect(about({ amount: "3", address: TO, gas: "1500000000000000000" })).toEqual({
      amount: "4.5",
      address: TO,
      gas: "1500000000000000000",
    })
    expect(about({ amount: "3", address: TO, chainId: 8453, lands: "1" })).toEqual({
      amount: "3",
      address: TO,
      chainId: 8453,
    })
  })

  it("refuses ETH for gas off Ethereum before it prices anything", async () => {
    const { sent, refreshed } = send(
      () => ({ quote: { minReceived: 9_500_000n } } as never),
      "9500000",
      { gas: "1000000000000000000" },
    )
    await expect(sent).rejects.toMatchObject({ code: "invariant" })
    expect(refreshed).toEqual([])
  })

  it.each([undefined, "", "0", "abc"])(
    "refuses invalid lands %o before it prices anything",
    async (lands) => {
      const { sent, refreshed } = send(
        () => ({ quote: { minReceived: 9_500_000n } } as never),
        lands,
      )
      await expect(sent).rejects.toMatchObject({ code: "invariant" })
      expect(refreshed).toEqual([])
    },
  )

  it("refuses an ether.fi Cash address on a chain ether.fi does not credit", async () => {
    const { sent, refreshed } = send(
      () => ({ quote: { minReceived: 9_500_000n } } as never),
      "9500000",
      { chainId: POLYGON, address: CASH, isCash: true },
    )
    await expect(sent).rejects.toMatchObject({ code: "invariant" })
    expect(refreshed).toEqual([])
  })

  it("refuses a coin the chain does not land before it prices anything", async () => {
    const { sent, refreshed } = send(
      () => ({ quote: { minReceived: 9_500_000n } } as never),
      "9500000",
      { chainId: POLYGON, coin: "USDT" },
    )
    await expect(sent).rejects.toMatchObject({ code: "invariant" })
    expect(refreshed).toEqual([])
  })

  it("prices it again, and refuses a price more than 1% under the reviewed one", async () => {
    const { sent, refreshed } = send(
      () => ({ quote: { minReceived: 9_400_000n } } as never),
      "9500000",
    )
    await expect(sent).rejects.toMatchObject({ code: "withdraw.bridgeRepriced" })
    expect(refreshed).toHaveLength(1)
  })

  it("prices it again at the fast exit's tip", async () => {
    const { sent, refreshed } = send(
      () => ({ quote: { minReceived: 9_400_000n } } as never),
      "9500000",
      { proverTip: "500" },
    )
    await expect(sent).rejects.toMatchObject({ code: "withdraw.bridgeRepriced" })
    expect(refreshed).toMatchObject([{ proverTip: 500n }])
  })

  it("refuses one whose amount fell below the bridge's least since the review", async () => {
    const { sent } = send(() => ({ below: true, floor: 20n }), "9500000")
    await expect(sent).rejects.toMatchObject({ code: "withdraw.bridgeRepriced" })
  })
})
