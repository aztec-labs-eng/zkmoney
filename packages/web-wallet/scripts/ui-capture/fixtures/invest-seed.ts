import { formatUnits, type Address, type Hex } from "viem"
import {
  RELAYER_MAX_PENDING_AGE_MS,
  USD_PRICE_DECIMALS,
  WalletError,
  type AssetMarket,
  type AssetPrice,
  type AssetPriceReads,
  type BuiltMove,
  type InvestLine,
  type MoveDirection,
  type MoveQuote,
  type Session,
  type SpotAsset,
} from "@obsidion/front-core"
import { fixtureState } from "./control"
import { field, ROLLUP, TX_HASH } from "./data"

const UNIT = 10n ** 18n
const DAY = 86_400_000

/** `?investFixture=trade`: ETH the profile names a trade for, some of it held, and its orders. */
export function investFixture(): "trade" | null {
  const name = new URLSearchParams(location.search).get("investFixture")
  if (name === null || !fixtureState()) return null
  if (name !== "trade") throw new WalletError("invariant", `unknown invest fixture ${name}`)
  return name
}

export const INVEST_ID = "eth"
export const INVEST_WORDS = {
  [INVEST_ID]: {
    name: "Ether",
    symbol: "ETH",
    about: "Ether is Ethereum's native coin. It pays network fees on Ethereum.",
    priceFrom: "DefiLlama",
    risk: "The price can go up or down",
  },
}

const WETH: Address = "0xC02aaA39b223FE8D0A0e5C4F27eAD9083C756Cc2"
const PORTAL: Address = "0xde1100000000000000000000000000000000e7e0"
/** $1,446.00 a token. */
const USD = 1_446n * 10n ** BigInt(USD_PRICE_DECIMALS)
const HELD = (15n * UNIT) / 100n
/** What the relayer takes of a buy, in dollars. */
const TIP = (39n * UNIT) / 100n
const SLIPPAGE_BPS = 100n

const bridge = (portal: Address, token: Address, l2: string) => ({
  portal,
  token,
  underlying: token,
  l2Token: `0x${l2.repeat(32)}`,
})

export const INVEST_ASSET = {
  id: INVEST_ID,
  held: bridge(PORTAL, WETH, "e7"),
  price: { kind: "defillama", coin: `ethereum:${WETH}` },
  market: { kind: "coinmarketcap", id: 1027 },
  trade: {
    base: bridge("0xde1100000000000000000000000000000000da01", WETH, "da"),
    executor: {
      id: "fea-multistep-capture",
      address: "0x0e5e000000000000000000000000000000000e5e",
    },
    conversion: "UniswapV3",
    path: [{ fee: 500, token: "0xA0b86991c6218b36c1d19d4a2e9Eb0cE3606eB48" }],
    maxSlippageBps: Number(SLIPPAGE_BPS),
  },
  decimals: 18,
  txAmountCap: 3n * UNIT,
} as unknown as SpotAsset

const price: AssetPrice = { usd: USD, at: 1_788_264_000 }

export const INVEST_LINE: InvestLine = {
  lines: [{ asset: INVEST_ASSET, units: HELD, price, value: (HELD * 1_446n * UNIT) / UNIT }],
  hydrated: true,
  failed: false,
}

/** The fixture's price reads: a fixed price, a day that fell, and a chart that wanders down. */
export const investPrices: AssetPriceReads = {
  price: async () => price,
  dayChange: async () => -142,
  chart: async (_coin, timeframe) => {
    const points = { "1H": 12, "1D": 24, "1W": 42, "1M": 30, "1Y": 52 }[timeframe]
    return Array.from({ length: points + 1 }, (_, i) => ({
      usd: USD + BigInt(Math.round(Math.sin(i * 0.9) * 9 + (points - i) * 0.9)) * 10n ** 8n,
      at: price.at - (points - i) * 3_600,
    }))
  },
}

export const investMarket = async (): Promise<AssetMarket> => ({
  marketCapUsd: 174_500_000_000n * 100n,
  volume24hUsd: 9_800_000_000n * 100n,
  fullyDilutedUsd: 174_500_000_000n * 100n,
  totalSupply: 120_690_000n * 100n,
})

/** A trade's quote at the fixture's price, less the tip and with the trade's floor. */
export function investQuote(direction: MoveDirection, amount: bigint): MoveQuote {
  const tip = direction === "in" ? TIP : (TIP * UNIT) / (1_446n * UNIT)
  if (amount <= tip)
    throw new WalletError("move.tipsExceedAmount", "capture", { data: { tips: String(tip) } })
  const routed = amount - tip
  const out = direction === "in" ? routed / 1_446n : routed * 1_446n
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

/** The fixture's orders: one on its way, one the relayer dropped, one done. */
export async function seedInvest(session: Session): Promise<void> {
  const { moves, withdrawals } = session
  const now = Date.now()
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
    destination: (direction === "in" ? PORTAL : INVEST_ASSET.trade!.base.portal) as Address,
  })
  const burned = (built: BuiltMove, phase: "finalizing_l1" | "done" = "finalizing_l1") =>
    withdrawals.create({
      localId: built.withdrawalLocalId!,
      networkId: ROLLUP,
      recipient: INVEST_ASSET.trade!.executor.address as Address,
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
