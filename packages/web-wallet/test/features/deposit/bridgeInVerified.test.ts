// @vitest-environment node
/**
 * Bridging in to a verified address over a fake provider, wallet client and origin chain: it is
 * priced on its own row, up to its own ceiling, in its route's coin alone, and gets no bridge call
 * once it stops taking deposits.
 */
import { beforeEach, describe, expect, it, vi } from "vitest"
import type { Address, Hex } from "viem"
import {
  admitDeposit,
  createBridgeIns,
  createContacts,
  createPortalCapacityStore,
  memoryBackend,
  memoryStore,
  NOMINAL_USD_VALUATION,
  openDatabase,
  VERIFIED_DEPOSIT_MARGIN_SECONDS,
  WalletError,
  type BridgeInQuote,
  type BridgeInQuoteRequest,
  type L1WalletView,
  type SipaDeposit,
} from "@obsidion/front-core"
import {
  openBridgeInFlow,
  type BridgeInSend,
} from "@obsidion/wallet-features/flows/deposit/bridgeInFlow"
import {
  bridgeInStart,
  bridgeQuoteKey,
} from "@obsidion/wallet-features/flows/deposit/bridgeInTransition"
import { selectQuote } from "@obsidion/wallet-features/flows/deposit/bridgeInQuoteView"
import { selectRecipientTakes } from "@obsidion/wallet-features/flows/deposit/depositScreenView"
import { testQuery } from "../../support/query"
import { testPlatform } from "../../support/page"

const ACCOUNT = `0x${"a1".repeat(20)}` as Address
const FRESH = `0x${"f0".repeat(20)}` as Address
const BASE_USDC = "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913" as Address
/** The verified route's coin. */
const L1_USDC = `0x${"c1".repeat(20)}` as Address
const L1_USDT = `0x${"c2".repeat(20)}` as Address
const SPOKE_POOL = `0x${"b5".repeat(20)}` as Address
const APPROVE = `0x${"01".repeat(32)}` as Hex
const DEPOSIT = `0x${"02".repeat(32)}` as Hex
/** The verified address's ceiling, 100 USDC, above the row's 25 USDC cap. */
const CEILING = 100_000_000n

/** Across's shape: 0.5 USDC of fee, the rest lands. An approval goes first. */
const priced = async (request: BridgeInQuoteRequest): Promise<BridgeInQuote> => {
  const input = request.inputAmount!
  return {
    inputAmount: input,
    maxInputAmount: input,
    outputAmount: input - 500_000n,
    expectedOutputAmount: input - 500_000n,
    fee: 500_000n,
    fillSeconds: 10,
    expiresAt: 60_000,
    txs: [
      { chainId: 8453, to: BASE_USDC, data: "0xa0" as Hex },
      { chainId: 8453, to: SPOKE_POOL, data: "0xb0" as Hex },
    ],
  }
}

/** Lands 30.5 of `outputToken`: above the row's 25 USDC cap, within the ceiling. */
const aboveCap = (outputToken = L1_USDC) =>
  ({
    originChainId: 8453,
    inputToken: BASE_USDC,
    destinationChainId: 1,
    outputToken,
    outputSymbol: "USDC",
    depositor: ACCOUNT,
    recipient: ACCOUNT,
    inputAmount: 31_000_000n,
  } as BridgeInQuoteRequest)

/** The row's bucket: plenty available, and at most 25 USDC per operation. */
const bucket = () =>
  createPortalCapacityStore(
    { chainId: 1, portal: SPOKE_POOL, token: L1_USDC },
    {
      read: async () => ({
        chainId: 1,
        portal: SPOKE_POOL,
        token: L1_USDC,
        decimals: 6,
        blockNumber: 1n,
        blockTimestamp: BigInt(Math.floor(Date.now() / 1000)),
        rateAtomicPerSecond: 1_000_000n,
        globalLimitAtomic: 1_000_000_000n,
        availableAtomic: 1_000_000_000n,
        txAmountCapAtomic: 25_000_000n,
      }),
      now: () => Date.now(),
      query: testQuery(),
    },
  )

/** The portal's answer: the verified row's fee, and its ceiling in the cap's place. */
const admitVerified = (quote: BridgeInQuote) =>
  admitDeposit(
    {
      token: { symbol: "USDC", decimals: 6, settlesIn: L1_USDC, swapped: false },
      depositFeeAtomic: 700_000n,
      minimumAtomic: 1_000_000n,
      txAmountCap: CEILING,
      verified: true,
    },
    {
      landedAtomic: quote.expectedOutputAmount,
      gross: { atomic: quote.inputAmount, decimals: 6, valuation: NOMINAL_USD_VALUATION },
    },
  )
/** The plain row's answer: at most 25 USDC per deposit. */
const admitPlain = (quote: BridgeInQuote) =>
  admitDeposit(
    {
      token: { symbol: "USDC", decimals: 6, settlesIn: L1_USDC, swapped: false },
      depositFeeAtomic: 400_000n,
      minimumAtomic: 1_000_000n,
      txAmountCap: 25_000_000n,
    },
    {
      landedAtomic: quote.expectedOutputAmount,
      gross: { atomic: quote.inputAmount, decimals: 6, valuation: NOMINAL_USD_VALUATION },
    },
  )

/** The screen's wall clock, ms. */
let clock = 0
/** Each origin transaction sent, by its data. */
let sent: string[]
/** Run while an approval's receipt, and then the nonce, is read. */
let onReceipt: () => void
let onNonce: () => void

function world() {
  const db = openDatabase(memoryBackend())
  const bridgeIns = createBridgeIns({ db })
  const clients = vi.fn(async () => ({
    account: ACCOUNT,
    chain: { id: 8453 } as never,
    walletClient: {
      sendTransaction: async (tx: { data: string }) => {
        sent.push(tx.data)
        return sent.length === 1 ? APPROVE : DEPOSIT
      },
    } as never,
  }))
  const flow = openBridgeInFlow(
    {
      l1Wallet: {
        view: memoryStore<L1WalletView>({
          account: ACCOUNT,
          accounts: [ACCOUNT],
          chainId: 8453,
          walletName: "Rabby",
          connecting: false,
          pickerOpen: false,
        }).readonly,
        clients,
      },
      platform: testPlatform(),
      quote: testQuery()<[BridgeInQuoteRequest], BridgeInQuote>("bridgeInQuote", {
        load: priced,
        stale: 0,
      }),
      // As the loader does, a verified quote is for the coin that lands, and refuses any but the
      // route's.
      depositFee: async (token, rail) => {
        if (rail !== "verified") return "0.4"
        if (token !== L1_USDC) throw new WalletError("config.invalid")
        return "0.7"
      },
      reader: () => ({
        waitForTransactionReceipt: (async () => {
          onReceipt()
          return { status: "success" }
        }) as never,
        getTransactionCount: (async () => {
          onNonce()
          return 7
        }) as never,
      }),
      bridgeIns,
      contacts: createContacts({ db, now: () => 1 }),
      track: vi.fn(),
      now: () => 1_000,
      initial: bridgeInStart(undefined, { chain: 8453, token: "USDC" }),
      report: vi.fn(),
    },
    () => ({ onSent: vi.fn() }),
  )
  flow.start(new AbortController().signal)
  return { flow, bridgeIns, clients }
}

/** What the screen passes for the verified rail: its recipient takes deposits until `until`, ms. */
function verifiedRail(until: number, row = L1_USDC): Partial<BridgeInSend> {
  const records = {
    records: [
      {
        sipaAddress: FRESH,
        verified: {
          authorizations: [
            {
              operationId: "authorize",
              deadline: Math.floor(until / 1000) + VERIFIED_DEPOSIT_MARGIN_SECONDS,
              maxAmount: "100000000",
              authorized: true,
              log: { operationId: "log", landed: true },
            },
          ],
        },
      } as SipaDeposit,
    ],
  }
  return {
    admit: admitVerified,
    depositFee: { shown: "0.7", row, rail: "verified" },
    ceiling: CEILING,
    takes: (to) => selectRecipientTakes(records, to, "verified", clock),
  }
}

/** Reviews `r`, then sends the review to FRESH. */
async function reviewAndSend(
  { flow }: ReturnType<typeof world>,
  r: BridgeInQuoteRequest,
  more: Partial<BridgeInSend>,
) {
  await flow.quote(r).read()
  await flow.review({ request: r, fresh: false, fixed: false })
  await flow.send({
    cleared: true,
    key: bridgeQuoteKey(r),
    reviewed: selectQuote(flow.state.get(), bridgeQuoteKey(r))!.answer!,
    request: r,
    fixed: false,
    recipient: async () => FRESH,
    units: { symbol: "USDC", inputDecimals: 6, outputSymbol: "USDC", outputDecimals: 6 },
    feeUsd: () => "0.5",
    walletName: "Rabby",
    admit: admitPlain,
    capacity: bucket(),
    depositFee: { shown: "0.4", row: L1_USDC },
    ...more,
  })
}

beforeEach(() => {
  clock = Date.now()
  sent = []
  onReceipt = () => {}
  onNonce = () => {}
})

describe("bridging in to a verified address", () => {
  it("bridges an amount above the one-transaction cap and within its ceiling, at its row's fee", async () => {
    const w = world()
    await reviewAndSend(w, aboveCap(), verifiedRail(clock + 3_600_000))
    expect(sent).toEqual(["0xa0", "0xb0"])
    expect(await w.bridgeIns.all()).toMatchObject([{ recipient: FRESH, inputAmount: "31000000" }])
  })

  it("asks no wallet to bridge the same amount to a plain address", async () => {
    const w = world()
    await reviewAndSend(w, aboveCap(), {})
    expect(w.clients).not.toHaveBeenCalled()
    expect(await w.bridgeIns.all()).toEqual([])
  })

  it("asks no wallet to bridge a coin other than its route's, which its address would never sweep", async () => {
    const w = world()
    await reviewAndSend(w, aboveCap(L1_USDT), verifiedRail(clock + 3_600_000, L1_USDT))
    expect(w.clients).not.toHaveBeenCalled()
    expect(await w.bridgeIns.all()).toEqual([])
  })

  it("asks no wallet once it stops taking deposits", async () => {
    const w = world()
    await reviewAndSend(w, aboveCap(), verifiedRail(clock - 1_000))
    expect(w.clients).not.toHaveBeenCalled()
    expect(w.flow.state.get()).toMatchObject({ sending: false, failure: "lapsed" })
  })

  it.each([
    ["the approval", () => void (onReceipt = () => void (clock += 120_000))],
    ["the nonce read", () => void (onNonce = () => void (clock += 120_000))],
  ])("sends no bridge call when it stops taking deposits during %s", async (_, during) => {
    const w = world()
    during()
    await reviewAndSend(w, aboveCap(), verifiedRail(clock + 60_000))
    expect(sent).toEqual(["0xa0"])
    expect(await w.bridgeIns.all()).toEqual([])
    expect(w.flow.state.get()).toMatchObject({ sending: false, failure: "lapsed" })
  })
})
