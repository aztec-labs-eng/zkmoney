import { WITHDRAW_RELAYER_TIP } from "@obsidion/core/constants"
import {
  memoryStore,
  SWAP_QUOTE_MAX_AGE_MS,
  type QueryEntry,
  type QueryState,
  type QuotedOffer,
  type SwapKey,
  type SwapQuote,
  type WithdrawalRecord,
} from "@obsidion/front-core/headless"
import { getAddress, type Address } from "viem"
import type { WithdrawCoin } from "../src/protocol"
import { afterEach, describe, expect, it, vi } from "vitest"
import {
  arrivalCommit,
  ETHERFI_READ_WAIT_MS,
  fasterOfferView,
  parseProverTip,
  quoteWithdrawal,
  quoteWithdrawalArrival,
  reportedWithdrawal,
  withdrawalSwap,
  type EtherfiReads,
  type PayoutReads,
  type WithdrawQuoteDeps,
} from "../src/app/withdraw"

const PORTAL = getAddress(`0x${"0b".repeat(20)}`)
const PLAIN = getAddress(`0x${"0e".repeat(20)}`)
const STABLECOIN = getAddress(`0x${"0f".repeat(20)}`)
const TO: Address = "0x8ba1f109551bD432803012645Ac136ddd64DBA72"
const TO_LOWER = TO.toLowerCase() as Address
const EXECUTORS: Record<Address, { address: Address; fee: bigint; portal: Address }> = {
  [PLAIN]: { address: PLAIN, fee: 1n, portal: PORTAL },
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

/**
 * A deployment whose stablecoin and plain executors take different fees, on `token`, and `records`
 * sent before.
 */
function deps(
  records: Partial<WithdrawalRecord>[] = [],
  token = TESTNET_DAI,
  reads = etherfi,
): WithdrawQuoteDeps {
  return {
    chain: {
      withdrawalExecutorAt: (address: Address) => ({ read: async () => EXECUTORS[address] }),
      oxideTuple: {
        read: async () => ({
          plainWithdrawalExecutor: PLAIN,
          stablecoinWithdrawalExecutor: STABLECOIN,
          portal: PORTAL,
          token,
        }),
      },
    } as never,
    withdrawals: memoryStore({ records: records as WithdrawalRecord[], hydrated: true }).readonly,
    etherfi: reads,
  }
}

const unreachable: WithdrawQuoteDeps = {
  chain: { oxideTuple: { read: () => Promise.reject(new Error("read the chain")) } } as never,
  withdrawals: memoryStore({ records: [], hydrated: true }).readonly,
  etherfi: {
    book: { all: () => Promise.reject(new Error("read the book")) },
    etherfiVerdict: () => answering(() => Promise.reject(new Error("read ether.fi"))),
  },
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
})

const PRICE = { relayerTip: 0n, amountOut: 24_870_000n, decimals: 6 }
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

  it("refuses a swap the fee leaves nothing of, before any burn", async () => {
    const reads = { arrival: priced, coins: offering("DAI", "USDC") }
    await expect(withdrawalSwap(reads, TO, 1n, "USDC")).rejects.toMatchObject({
      code: "withdraw.swapFeeUnavailable",
    })
  })

  it("forwards proverTip to the arrival read for swapped payouts", async () => {
    const seen: (bigint | undefined)[] = []
    const reads: PayoutReads = {
      arrival: async (_recipient, _amount, _coin, tip) => {
        seen.push(tip)
        return PRICE
      },
      coins: offering("DAI", "USDC"),
    }
    expect(await withdrawalSwap(reads, TO, BURN, "USDC", 750_000n)).toEqual(PRICE)
    expect(seen).toEqual([750_000n])
  })
})

describe("quoteWithdrawalArrival", () => {
  it.each([
    ["the price", BURN, { atomic: "24870000", decimals: 6 }],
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

  it("passes proverTip to the arrival read and refuses a malformed tip", async () => {
    const seen: (bigint | undefined)[] = []
    const reader = async (_: Address, __: bigint, ___: WithdrawCoin, tip?: bigint) => {
      seen.push(tip)
      return PRICE
    }
    await quoteWithdrawalArrival(reader, { address: TO, coin: "USDC", proverTip: "500" }, BURN)
    expect(seen).toEqual([500n])
    await expect(
      quoteWithdrawalArrival(noPrice, { address: TO, coin: "USDC", proverTip: "-1" }, BURN),
    ).rejects.toMatchObject({ code: "invariant" })
  })
})

describe("arrivalCommit", () => {
  const fee = { swapRelayerTip: 0n, floorAtomic: 25_000n } as SwapQuote["fee"]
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
    ["the estimate with its swap's relayer tip", BURN, PRICE],
    ["nothing when the fee leaves nothing to swap", 1n, undefined],
  ])("commits to %s", async (_, amount, commit) => {
    expect(await arrivalCommit(swapQuote, TO, amount, "USDC")).toEqual(commit)
  })

  it("includes proverTip in the swap quote key so sheet and confirm share the same quote", async () => {
    keys.length = 0
    await arrivalCommit(swapQuote, TO, BURN, "USDC", 123_456n)
    expect(keys[0]?.proverTip).toBe(123_456n)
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
