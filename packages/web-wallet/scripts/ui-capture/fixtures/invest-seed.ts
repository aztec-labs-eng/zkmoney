import { formatUnits, zeroAddress, type Address, type Hex } from "viem"
import {
  WalletError,
  spotUsd,
  type AssetMarket,
  type AssetPrice,
  type AssetPriceReads,
  type DepositTokenOption,
  type InvestLine,
  type Session,
  type SipaDepositFields,
  type SpotAsset,
} from "@obsidion/front-core"
import type { AcrossOutToken } from "@obsidion/sdk"
import type { InvestWithdrawQuote } from "../../../../wallet-features/src/flows/withdraw/investWithdraw"
import { DEMO_L1_TOKEN, DEMO_L2_ADDRESS } from "../../../src/dev/demoFixtures"
import { fixtureState } from "./control"
import { field, ROLLUP, TX_HASH } from "./data"
import { DEMO_ORIGIN } from "./processing-origin"

const UNIT = 10n ** 18n
const DAY = 86_400_000
const MINUTE = 60_000

const KINDS = ["held", "arriving", "bridging", "heldBridging", "long"] as const
export type InvestFixture = (typeof KINDS)[number]

/** Keeps the fixture across the app's own navigation, which drops the query. */
const KEY = "ui-capture.invest-fixture"

/**
 * `?investFixture=<kind>`: ETH listed and priced, with its activity.
 * - `held`: 0.5 ETH held, landed a couple of minutes ago, and a dollar deposit that landed today;
 * - `arriving`: none held, and 0.5 ETH on its way;
 * - `bridging`: as `arriving`, with 0.0998 ETH bridged in from Base, filled, its address not yet
 *   funded, each with its fee stored unless `?feeKnown=no`;
 * - `heldBridging`: 0.3 ETH held, and the same bridge-in from Base on its way;
 * - `long`: as `held`, with a dollar deposit large enough that its amount wraps in the bell.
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

export const WETH: Address = "0xC02aaA39b223FE8D0A0e5C4F27eAD9083C756Cc2"
/** The ETH row's cap on one credit, as staging's forwarding table reads it. */
export const ETH_ROW_CAP = 3n * 10n ** 17n
export const PORTAL: Address = "0xde1100000000000000000000000000000000e7e0"
const EXECUTOR: Address = "0x0e5e000000000000000000000000000000000e5e"
/** $3,424.80 a token, at the price's 8 decimals. */
const USD = 342_480_000_000n
const HELD = UNIT / 2n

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
    // Wrapped ether's bridge: the withdraw flow offers it as From.
    tuple: { bridgeKey: "weth" },
  },
  price: { kind: "defillama", coin: `ethereum:${WETH}` },
  market: { kind: "coinmarketcap", id: 1027 },
  decimals: 18,
  txAmountCap: 3n * UNIT,
} as unknown as SpotAsset

/** The ETH row's own token, WETH, under the asset's symbol, as the profile names its portal. */
export const INVEST_ROW_COIN: DepositTokenOption = {
  address: WETH,
  symbol: "ETH",
  decimals: 18,
  settlesIn: WETH,
  swapped: false,
}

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
  const units =
    kind === "arriving" || kind === "bridging"
      ? 0n
      : kind === "heldBridging"
      ? (3n * UNIT) / 10n
      : HELD
  return {
    lines: [{ asset: INVEST_ASSET, units, price, value: spotUsd(units, 18, price) }],
    hydrated: true,
    failed: false,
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
  if (kind !== "arriving" && kind !== "bridging" && kind !== "heldBridging") {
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
    return
  }
  if (kind !== "heldBridging")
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
      // Its funding pass read the WETH row's fee, unless `?feeKnown=no` says it could not.
      ...(kind === "bridging" && feeKnown() && { fee: SWEEP_FEE.toString() }),
    } satisfies SipaDepositFields)
  if (kind !== "bridging" && kind !== "heldBridging") return
  await session.bridgeIns.rebuild({
    originTxHash: TX_HASH as Hex,
    fillTxHash: `0x${"f1".repeat(32)}`,
    originChainId: 8453,
    depositor: `0x${"a1".repeat(20)}`,
    recipient: `0x${"b1".repeat(20)}`,
    symbol: "ETH",
    inputAmount: (UNIT / 10n).toString(),
    outputAmount: ((UNIT * 998n) / 10_000n).toString(),
    fee: ((UNIT * 2n) / 10_000n).toString(),
    inputDecimals: 18,
    outputSymbol: "WETH",
    outputDecimals: 18,
    outputToken: WETH,
    status: "filled",
    startTime: now - 3 * MINUTE,
    endTime: now - 2 * MINUTE,
    // The fee its review quoted, unless `?feeKnown=no` seeds it as rebuilt from its fill.
    ...(feeKnown() && { sweepFee: SWEEP_FEE.toString() }),
  })
}

/** The fixture's network fee and protocol fee for a withdrawal as ETH. */
const WITHDRAW_NETWORK_FEE = 4n * 10n ** 14n
const WITHDRAW_PROTOCOL_FEE = 10n ** 14n

/**
 * A withdrawal as ETH priced from the fixture's fees, with no L1 to simulate its release. One to
 * another network than Ethereum's `l1ChainId` pays Across its fee too.
 */
export function investWithdrawQuote(
  amount: bigint,
  chainId = 1,
  l1ChainId = 1,
  token: AcrossOutToken = "ETH",
): InvestWithdrawQuote {
  const bridgeFee = chainId === l1ChainId ? 0n : WITHDRAW_BRIDGE_FEE
  const fees = WITHDRAW_NETWORK_FEE + WITHDRAW_PROTOCOL_FEE + bridgeFee
  if (amount <= fees) throw new WalletError("move.tipsExceedAmount", `${amount} under ${fees}`)
  const deposit = amount - fees + bridgeFee
  if (bridgeFee > 0n && deposit < ACROSS_LEAST) {
    throw new WalletError("withdraw.bridgeOutOfRange", `deposit ${deposit} under ${ACROSS_LEAST}`, {
      data: { least: (ACROSS_LEAST + fees - bridgeFee).toString() },
    })
  }
  const left = amount - fees
  // USDC and USDT land the ether's dollars, at the fixture's price, in 6 decimals.
  const receives = token === "ETH" ? left : (left * USD) / 10n ** 20n
  return {
    amount,
    networkFee: WITHDRAW_NETWORK_FEE,
    relayerFloor: WITHDRAW_NETWORK_FEE,
    protocolFee: WITHDRAW_PROTOCOL_FEE,
    bridgeFee,
    receives,
    output: { token, decimals: token === "ETH" ? 18 : 6 },
    ...(bridgeFee > 0n && {
      across: { fee: bridgeFee, conversionMinOut: receives, minReceived: receives },
    }),
  }
}

/** Across's cut of a withdrawal to another network: about two cents. */
const WITHDRAW_BRIDGE_FEE = (UNIT * 6n) / 1_000_000n

/** The least Across takes to another network, as its limits read on mainnet. */
const ACROSS_LEAST = (UNIT * 34n) / 100_000n

/** The WETH row's sweep fee. */
const SWEEP_FEE = (UNIT * 27n) / 100_000n

/** `?feeKnown=no`, kept across the app's own navigation as the fixture is. */
const feeKnown = () => {
  const given = new URLSearchParams(location.search).get("feeKnown")
  if (given !== null) sessionStorage.setItem(FEE_KEY, given)
  return (given ?? sessionStorage.getItem(FEE_KEY)) !== "no"
}
const FEE_KEY = "ui-capture.fee-known"
