import { formatUnits, zeroAddress, type Address, type Hex } from "viem"
import {
  RELAYER_MAX_PENDING_AGE_MS,
  WalletError,
  spotUsd,
  type AssetMarket,
  type AssetPrice,
  type AssetPriceReads,
  type BuiltMove,
  type DepositTokenOption,
  type InvestLine,
  type MoveDirection,
  type MoveQuote,
  type Session,
  type SipaDepositFields,
  type SpotAsset,
} from "@obsidion/front-core"
import { DEMO_L1_TOKEN, DEMO_L2_ADDRESS } from "../../../src/dev/demoFixtures"
import { fixtureState } from "./control"
import { field, ROLLUP, TX_HASH } from "./data"
import { DEMO_ORIGIN } from "./processing-origin"

const UNIT = 10n ** 18n
const DAY = 86_400_000
const MINUTE = 60_000

const KINDS = ["held", "arriving", "long", "trade"] as const
export type InvestFixture = (typeof KINDS)[number]

/** Keeps the fixture across the app's own navigation, which drops the query. */
const KEY = "ui-capture.invest-fixture"

/**
 * `?investFixture=<kind>`: ETH listed and priced, with its activity.
 * - `held`: 0.5 ETH held, landed a couple of minutes ago, and a dollar deposit that landed today;
 * - `arriving`: none held, and 0.5 ETH on its way;
 * - `long`: as `held`, with a dollar deposit large enough that its amount wraps in the bell.
 * - `trade`: 0.5 ETH held, with a buy on its way, a sale the relayer dropped and a buy done.
 */
export function investFixture(): InvestFixture | null {
  if (!fixtureState()) return null
  const name =
    new URLSearchParams(location.search).get("investFixture") ?? sessionStorage.getItem(KEY)
  if (name === null) return null
  if (!(KINDS as readonly string[]).includes(name))
    throw new WalletError("invariant", `unknown invest fixture ${name}`)
  sessionStorage.setItem(KEY, name)
  return name as InvestFixture
}

export const INVEST_ID = "eth"
export const INVEST_WORDS = {
  [INVEST_ID]: {
    name: "Ether",
    symbol: "ETH",
    about: "Ether is Ethereum's native coin. It pays network fees on Ethereum.",
    description:
      "Ethereum is the decentralized world computer. Ether is the native coin that powers the network. Hold it privately here, on zk.money.\n\nDigital assets such as Ether (ETH) are subject to price volatility.",
    priceFrom: "DefiLlama",
    risk: "The price can go up or down",
  },
}

const WETH: Address = "0xC02aaA39b223FE8D0A0e5C4F27eAD9083C756Cc2"
const PORTAL: Address = "0xde1100000000000000000000000000000000e7e0"
const EXECUTOR: Address = "0x0e5e000000000000000000000000000000000e5e"
/** $3,424.80 a token, at the price's 8 decimals. */
const USD = 342_480_000_000n
const HELD = UNIT / 2n
/** What the relayer takes of a buy, in dollars. */
const TIP = (39n * UNIT) / 100n
const SLIPPAGE_BPS = 100n
/** Dollars a token, whole: the price the fixture's trades fill at. */
const USD_WHOLE = 3_424n

const L2_TOKEN = `0x${"e7".repeat(32)}`

export const INVEST_ASSET = {
  id: INVEST_ID,
  kind: "spot",
  l2Token: L2_TOKEN,
  held: {
    portal: PORTAL,
    token: WETH,
    underlying: WETH,
    l2Token: L2_TOKEN,
  },
  price: { kind: "defillama", coin: `ethereum:${WETH}` },
  market: { kind: "coinmarketcap", id: 1027 },
  trade: {
    base: {
      portal: "0xde1100000000000000000000000000000000da01",
      token: WETH,
      underlying: WETH,
      l2Token: `0x${"da".repeat(32)}`,
    },
    executor: { id: "fea-multistep-capture", address: EXECUTOR },
    conversion: "UniswapV3",
    path: [{ fee: 500, token: "0xA0b86991c6218b36c1d19d4a2e9Eb0cE3606eB48" }],
    maxSlippageBps: Number(SLIPPAGE_BPS),
  },
  decimals: 18,
  txAmountCap: 3n * UNIT,
} as unknown as SpotAsset

/** The coin the asset's deposit address takes: ether, which it wraps. */
export const INVEST_COIN: DepositTokenOption = {
  address: zeroAddress,
  symbol: "ETH",
  decimals: 18,
  settlesIn: WETH,
  swapped: false,
}

const price: AssetPrice = { usd: USD, at: 1_797_350_000 }

export function investLine(kind: InvestFixture): InvestLine {
  const units = kind === "arriving" ? 0n : HELD
  return {
    lines: [{ asset: INVEST_ASSET, units, price, value: spotUsd(units, 18, price) }],
    hydrated: true,
    failed: false,
    // Read now: the units hold every buy the fixture claimed before.
    unitsReadAt: new Map([[INVEST_ASSET.id, Date.now()]]),
    // The trade fixture's running buy of $100.
    arriving: kind === "trade" ? 100n * UNIT : 0n,
  }
}

/** The fixture's price reads: a fixed price, a day that rose 1.21%, and a chart that climbs. */
export const investPrices: AssetPriceReads = {
  price: async () => price,
  dayChange: async () => 121,
  chart: async (_coin, timeframe) => {
    const points = { "1H": 12, "1D": 24, "1W": 42, "1M": 30, "1Y": 52 }[timeframe]
    return Array.from({ length: points + 1 }, (_, i) => ({
      usd: USD - BigInt(Math.round(Math.sin(i * 0.9) * 9 + (points - i) * 1.6)) * 10n ** 8n,
      at: price.at - (points - i) * 3_600,
    }))
  },
}

export const investMarket = async (): Promise<AssetMarket> => ({
  marketCapUsd: 418_850_000_000n * 100n,
  volume24hUsd: 18_420_000_000n * 100n,
  fullyDilutedUsd: 418_850_000_000n * 100n,
  totalSupply: 122_300_000n * 100n,
})

/** A trade's quote at the fixture's price, less the tip and with the trade's floor. */
export function investQuote(direction: MoveDirection, amount: bigint): MoveQuote {
  const tip = direction === "in" ? TIP : (TIP * UNIT) / (USD_WHOLE * UNIT)
  if (amount <= tip)
    throw new WalletError("move.tipsExceedAmount", "capture", { data: { tips: String(tip) } })
  const routed = amount - tip
  const out = direction === "in" ? routed / USD_WHOLE : routed * USD_WHOLE
  const min = (out * (10_000n - SLIPPAGE_BPS)) / 10_000n
  return {
    routed,
    relayerTip: tip,
    conversionOut: out,
    conversionMinOut: min,
    expectedOut: out,
    minOut: min,
    withdrawalFee: 0n,
  }
}

/** The asset's activity: deposits and a withdrawal over the month, and the kind's newest deposit. */
export async function seedInvest(session: Session, kind: InvestFixture): Promise<void> {
  const { sipaDeposits, withdrawals, operations } = session
  const now = Date.now()
  const base = {
    recipientL2Address: DEMO_L2_ADDRESS,
    messageSecret: field("0d"),
    recipientHash: field("0e"),
    recoveryAddress: DEMO_ORIGIN.protocol === "legacy-eoa" ? DEMO_ORIGIN.recoveryAddress : "",
    origin: DEMO_ORIGIN,
    l1ChainId: session.page.config.l1ChainId,
    networkId: ROLLUP,
  }
  const landed = (byte: string, amount: bigint, at: number, token: Address = WETH) =>
    sipaDeposits.adopt({
      ...base,
      sipaAddress: `0x${byte.repeat(20)}` as Address,
      phase: "claimed",
      amountAtomic: amount.toString(),
      netAmount: amount.toString(),
      tokenSymbol: token === WETH ? "WETH" : "DAI",
      tokenAddress: token,
      tokenDecimals: 18,
      startTime: at - 7 * MINUTE,
      endTime: at,
      sweepTxHash: TX_HASH as Hex,
    } satisfies SipaDepositFields)
  await landed("d1", UNIT / 10n, now - 14 * DAY)
  await landed("d2", UNIT / 5n, now - 7 * DAY)
  await withdrawals.create({
    localId: "capture-invest-withdrawal",
    networkId: ROLLUP,
    recipient: "0x5e0de4c0ffee00000000000000000000000000e7",
    amount: formatUnits((3n * UNIT) / 10n, 18),
    rawAmount: ((3n * UNIT) / 10n).toString(),
    tokenSymbol: "WETH",
    tokenDecimals: 18,
    recipientProvenance: "saved-recipient",
    phase: "done",
    startTime: now - 3 * DAY,
    endTime: now - 3 * DAY + 14 * MINUTE,
    minedAt: now - 3 * DAY,
    l2TxHash: TX_HASH as Hex,
    blockNumber: 4212,
    deployment: { portal: PORTAL, l2Token: INVEST_ASSET.held.l2Token as Hex, executor: EXECUTOR },
    executorUnwrap: { executor: EXECUTOR, nonce: field("6e") as Hex },
  })
  if (kind !== "arriving") {
    // Yesterday's send, already read: the bell's one row that opens no page of its own.
    const sentAt = now - 23 * 60 * MINUTE - 32 * MINUTE
    await operations.begin(
      { operationId: "capture-invest-send", flow: "send", summary: "$24.00 to @ada" },
      sentAt,
    )
    await operations.apply("capture-invest-send", { type: "sent", txHash: TX_HASH })
    await operations.apply("capture-invest-send", { type: "settled", at: sentAt, txHash: TX_HASH })
    await operations.apply("capture-invest-send", { type: "read", at: sentAt })
    operations.release("capture-invest-send")
    const dollars =
      kind === "long" ? 123_456_789_012_345n * UNIT + (67n * UNIT) / 100n : 250n * UNIT
    await landed("d4", dollars, now - 5.5 * 60 * MINUTE, DEMO_L1_TOKEN as Address)
    await landed("d3", HELD, now - 2 * MINUTE)
    if (kind === "trade") await seedOrders(session)
    return
  }
  await sipaDeposits.adopt({
    ...base,
    sipaAddress: `0x${"d3".repeat(20)}` as Address,
    phase: "sweeping",
    amountAtomic: HELD.toString(),
    tokenSymbol: "ETH",
    tokenAddress: zeroAddress,
    rowToken: WETH,
    tokenDecimals: 18,
    startTime: now - MINUTE,
  } satisfies SipaDepositFields)
}

/** The fixture's orders: one on its way, one the relayer dropped, one done. */
async function seedOrders(session: Session): Promise<void> {
  const { moves, withdrawals } = session
  const now = Date.now()
  const trade = INVEST_ASSET.trade!
  const order = (
    id: string,
    direction: MoveDirection,
    amount: bigint,
    startTime: number,
  ): BuiltMove => ({
    id,
    holdingId: INVEST_ID,
    direction,
    trade: true,
    amount,
    nonce: field("6e") as Hex,
    recipientCommitment: field("6f") as Hex,
    scanFrom: 0n,
    startTime,
    quote: investQuote(direction, amount),
    withdrawalLocalId: `capture-burn-${id}`,
    rail: "executor",
    destination: (direction === "in" ? PORTAL : trade.base.portal) as Address,
  })
  const burned = (built: BuiltMove, phase: "finalizing_l1" | "done" = "finalizing_l1") =>
    withdrawals.create({
      localId: built.withdrawalLocalId!,
      networkId: ROLLUP,
      recipient: trade.executor.address as Address,
      amount: formatUnits(built.amount, 18),
      rawAmount: built.amount.toString(),
      tokenSymbol: built.direction === "in" ? "DAI" : "WETH",
      tokenDecimals: 18,
      recipientProvenance: "saved-recipient",
      phase,
      startTime: built.startTime,
      ...(phase === "done" ? { endTime: built.startTime + 840_000 } : {}),
      minedAt: built.startTime,
      l2TxHash: TX_HASH as Hex,
      blockNumber: 4212,
    })
  const running = order("capture-order-running", "in", 100n * UNIT, now - 240_000)
  const dropped = order(
    "capture-order-dropped",
    "out",
    UNIT / 20n,
    now - RELAYER_MAX_PENDING_AGE_MS - DAY,
  )
  const done = order("capture-order-done", "in", 250n * UNIT, now - 2 * DAY)
  for (const built of [running, dropped, done]) {
    await moves.apply(built.id, { type: "built", record: built })
    await moves.apply(built.id, { type: "burnMined" })
    await burned(built, built === done ? "done" : "finalizing_l1")
  }
  const landed = done.quote.conversionOut
  await moves.apply(done.id, { type: "released", txHash: TX_HASH as Hex, assets: landed })
  await moves.apply(done.id, {
    type: "depositSeen",
    txHash: TX_HASH as Hex,
    deposit: { inboxIndex: 91n, amount: landed, at: done.startTime + 780_000 },
  })
  await moves.apply(done.id, { type: "claimed", at: done.startTime + 840_000 })
}
