import type { Address } from "viem"
import { DEFAULT_DECIMALS } from "@obsidion/core/constants"
import {
  NOMINAL_USD_VALUATION,
  decimalPlaces,
  exceedsBalance,
  isDecimalAmount,
  withdrawalMaxNet,
  type BalanceView,
  fasterIsWorthIt,
  type FasterWithdrawal,
  type WithdrawalEta,
  type WithdrawalProvenance,
  type WithdrawalQuoteState,
} from "@obsidion/front-core/headless"
import type { BridgeOutToken } from "@obsidion/sdk"
import { parseUnits } from "viem"
import { withdrawalLimitProblem } from "../../limits/withdrawalLimit"
import type { BridgeOutChoice } from "./bridgeOut"
import {
  bridgeOutDecimals,
  type BridgeOutAnswer,
  type BridgeOutAsk,
  type BridgeOutChain,
  type BridgeOutPriced,
} from "./bridgeOutQuote"
import { freshDaiForGas, type FreshQuote } from "./freshAddressGateway"
import type { WithdrawalSpeed } from "../../withdraw/withdrawalSpeed"
import { withdrawalReceiveAsset, type WithdrawalReceiveAsset } from "../../withdraw/withdrawAssets"
import type { LimitProblem } from "../../limits/publicLimitWords"

export type WithdrawRoute =
  | { kind: "direct"; quote: FreshQuote }
  | { kind: "swap"; quote: FreshQuote }
  | { kind: "bridge"; choice: BridgeOutChoice }

export interface WithdrawPlan {
  recipient: Address
  name?: string
  provenance?: WithdrawalProvenance
  chainId: number
  coin: WithdrawalReceiveAsset
  amountAtomic: bigint
  gasAtomic: bigint
  burnAtomic: bigint
  receivedAtomic: bigint
  receivedDecimals: number
  speed: WithdrawalSpeed
  proverTip: bigint
  route: WithdrawRoute
  fresh: boolean
  etaMinutes?: number
}

export type WithdrawStep = "etherfi" | "address" | "amount" | "gas" | "review" | "status"

export interface Chosen {
  recipient: Address
  name?: string
  etherfi?: boolean
  unsaved?: boolean
  provenance?: WithdrawalProvenance
}

export interface WithdrawSolve {
  from: bigint
  tries: number
  fee?: bigint
}

export interface WithdrawQuoteState {
  history: readonly WithdrawStep[]
  chosen?: Chosen
  route: { chainId: number; coin: WithdrawalReceiveAsset }
  amount: { text: string; side: "from" | "to"; maxed: boolean }
  gasAtomic: bigint
  speed?: WithdrawalSpeed
  solve?: WithdrawSolve
  bridge?: { key: string; answer: BridgeOutAnswer }
  floor?: { route: string; floor: bigint }
  lastFee?: { route: string; fee: bigint }
}

export interface WithdrawContext {
  l1ChainId: number
  l1Name: string
  routes: readonly BridgeOutChain[]
  ethCoins: readonly WithdrawalReceiveAsset[]
  gasOffered: boolean
  contract: boolean
  hasEth: boolean
  fresh: boolean
  cleared: boolean
  offer?: FasterWithdrawal
  eta?: WithdrawalEta
  speedLoading: boolean
}

export interface WithdrawQuotes extends WithdrawContext {
  swap: WithdrawalQuoteState
  gasless: WithdrawalQuoteState
  bridge: { status: "idle" | "waiting" | "answered" | "failed" }
}

export interface WithdrawBalance {
  wallet: BalanceView
  txAmountCap?: bigint
}

export const GAS_CHIPS: readonly bigint[] = [0n, 1n, 5n, 10n, 15n].map(
  (d) => d * 10n ** BigInt(DEFAULT_DECIMALS),
)
const DEFAULT_GAS = [GAS_CHIPS[2]!, GAS_CHIPS[1]!]

const STABLE_DECIMALS = 6
export const CENT = 10n ** BigInt(DEFAULT_DECIMALS - 2)
const FLOOR_PROBE = 100n * 10n ** BigInt(DEFAULT_DECIMALS)

export const bridgeKey = (ask: Pick<BridgeOutAsk, "chainId" | "token" | "amount">) =>
  `${ask.chainId}:${ask.token}:${ask.amount}`
export const feeRoute = (chainId: number, coin: string, proverTip: bigint) =>
  `${chainId}:${coin}:${proverTip}`

export const bridgeLanded = (quote: Pick<BridgeOutPriced, "minReceived">, decimals: number) =>
  quote.minReceived * 10n ** BigInt(DEFAULT_DECIMALS - decimals)

export const bridgeFee = (amount: bigint, quote: BridgeOutPriced, decimals: number) => {
  const landed = bridgeLanded(quote, decimals)
  return amount > landed ? amount - landed : 0n
}

function decimalsOf(onL1: boolean, coin: WithdrawalReceiveAsset, chainId: number): number {
  if (!onL1) return bridgeOutDecimals(coin as BridgeOutToken, chainId)
  return coin === "USDC" || coin === "USDT" ? STABLE_DECIMALS : DEFAULT_DECIMALS
}

const parsed = (text: string, decimals: number): bigint | undefined =>
  isDecimalAmount(text) && decimalPlaces(text) <= decimals ? parseUnits(text, decimals) : undefined

export function withdrawAsks(
  state: WithdrawQuoteState,
  ctx: WithdrawContext,
  balance: WithdrawBalance,
) {
  const { wallet, txAmountCap } = balance
  const bridgeRoutes = ctx.routes
  const offered = (id: number): readonly WithdrawalReceiveAsset[] =>
    id === ctx.l1ChainId
      ? ctx.ethCoins
      : bridgeRoutes.find((r) => r.chain.chainId === id)?.tokens.map((t) => t.symbol) ?? []
  const route = bridgeRoutes.find((r) => r.chain.chainId === state.route.chainId)
  const chainId = route ? route.chain.chainId : ctx.l1ChainId
  const onL1 = chainId === ctx.l1ChainId
  const coins = offered(chainId)
  const coin = coins.includes(state.route.coin) ? state.route.coin : coins[0] ?? "DAI"
  const step = state.history.at(-1)
  const gasStep = onL1 && ctx.gasOffered && coin !== "ETH"
  const gasApplied = gasStep && state.history.includes("gas")
  const balanceAtomic = wallet.main?.atomic ?? 0n
  const toDecimals = decimalsOf(onL1, coin, chainId)
  const typedDecimals = state.amount.side === "to" ? toDecimals : DEFAULT_DECIMALS
  const typedAtomic = parsed(state.amount.text, typedDecimals)
  const max = wallet.main
    ? withdrawalMaxNet({
        spendableAtomic: balanceAtomic,
        feeAtomic: 0n,
        decimals: DEFAULT_DECIMALS,
        valuation: NOMINAL_USD_VALUATION,
        txAmountCap,
      })
    : undefined
  const maxAtomic =
    max?.status === "available" ? (max.bound === "balance" ? balanceAtomic : max.atomic) : undefined
  const canMax = wallet.readThisSession && maxAtomic !== undefined && maxAtomic > 0n
  const fundsAtomic =
    state.amount.side === "to"
      ? typedAtomic
        ? state.solve?.from
        : undefined
      : state.amount.maxed && canMax
      ? maxAtomic
      : typedAtomic || undefined
  const fits = (gas: bigint) => (fundsAtomic ?? 0n) + gas <= balanceAtomic
  const defaultGasAtomic = ctx.hasEth ? 0n : DEFAULT_GAS.find(fits) ?? 0n
  const chipAtomic =
    step === "gas" && state.gasAtomic > 0n && !fits(state.gasAtomic)
      ? defaultGasAtomic
      : state.gasAtomic
  const gasAtomic = gasApplied ? chipAtomic : 0n
  const daiForGas = onL1 ? freshDaiForGas(coin, gasAtomic) : 0n
  const { offer } = ctx
  const speed = state.speed ?? (offer ? "faster" : "standard")
  const settled = !!offer && !fasterIsWorthIt(offer)
  const pricedTip = speed === "faster" && offer && !settled ? offer.proverTip : 0n
  const gaslessLive = onL1 && gasAtomic > 0n && (step === "gas" || step === "review")
  return {
    bridgeRoutes,
    offered,
    route,
    chainId,
    onL1,
    coin,
    step,
    gasStep,
    gasApplied,
    balanceAtomic,
    toDecimals,
    typedDecimals,
    typedAtomic,
    max,
    maxAtomic,
    canMax,
    fundsAtomic,
    fits,
    defaultGasAtomic,
    chipAtomic,
    gasAtomic,
    daiForGas,
    speed,
    settled,
    pricedTip,
    swapAsk: {
      receiveAsset: onL1 ? coin : ("DAI" as const),
      amountAtomic: onL1 && fundsAtomic !== undefined ? fundsAtomic + gasAtomic : undefined,
      proverTip: pricedTip,
      daiForGas,
    },
    gaslessAsk: {
      receiveAsset: gaslessLive ? coin : ("DAI" as const),
      amountAtomic: gaslessLive ? fundsAtomic : undefined,
      proverTip: pricedTip,
      daiForGas: 0n,
    },
    gaslessLive,
  }
}

export type WithdrawAsks = ReturnType<typeof withdrawAsks>

export function bridgeAsk(
  asks: WithdrawAsks,
  fixedFee: bigint | undefined,
): (BridgeOutAsk & { probe: boolean }) | undefined {
  const { onL1, route, fundsAtomic, coin, pricedTip } = asks
  if (onL1 || !route || !fundsAtomic) return undefined
  const probe = fixedFee !== undefined && fundsAtomic <= fixedFee
  const amount = probe ? fixedFee + FLOOR_PROBE : fundsAtomic
  return {
    provider: route.provider,
    l2Token: route.l2Token,
    chainId: route.chain.chainId,
    token: coin as BridgeOutToken,
    amount,
    proverTip: pricedTip,
    probe,
  }
}

export function selectWithdrawQuote(
  state: WithdrawQuoteState,
  quotes: WithdrawQuotes,
  balance: WithdrawBalance,
) {
  const asks = withdrawAsks(state, quotes, balance)
  const { wallet, txAmountCap } = balance
  const { onL1, route, coin, fundsAtomic, gasAtomic, toDecimals, pricedTip, settled } = asks
  const { offer } = quotes
  const quote = quotes.swap
  const gaslessQuote = asks.gaslessLive ? quotes.gasless : quote
  const asset = withdrawalReceiveAsset(coin)
  const direct = onL1 && asset.direct && asks.daiForGas === 0n

  const gasTopUp =
    quote.fee && gaslessQuote.fee
      ? quote.fee.floorAtomic > gaslessQuote.fee.floorAtomic
        ? quote.fee.floorAtomic - gaslessQuote.fee.floorAtomic
        : 0n
      : undefined
  const topUp = gasAtomic > 0n ? gasTopUp ?? 0n : 0n
  const topUpPending =
    gasAtomic > 0n &&
    (gasTopUp === undefined || quote.status !== "ready" || gaslessQuote.status !== "ready")
  const burnAtomic =
    fundsAtomic === undefined ? undefined : onL1 ? fundsAtomic + gasAtomic + topUp : fundsAtomic
  const fixedBridgeFee = onL1 ? undefined : quote.fee?.floorAtomic
  const ask = bridgeAsk(asks, fixedBridgeFee)
  const underFixed = !!ask?.probe
  const key = ask && bridgeKey(ask)
  const routeKey = feeRoute(asks.chainId, coin, pricedTip)
  const bridgeAnswer = key && state.bridge?.key === key ? state.bridge.answer : undefined
  const bridgeFailed = !!key && quotes.bridge.status === "failed"
  const bridgeQuote = underFixed || bridgeFailed ? undefined : bridgeAnswer?.quote
  const bridgeBelow = underFixed || (!bridgeFailed && !!bridgeAnswer?.below)
  const bridgeFloorAtomic = state.floor?.route === routeKey ? state.floor.floor : undefined
  const bridgeQuoting =
    !!key &&
    !bridgeFailed &&
    !bridgeAnswer?.below &&
    (underFixed ? !bridgeAnswer : !bridgeQuote || bridgeQuote.proverTip !== pricedTip)

  const feeAtomic = onL1
    ? gaslessQuote.fee?.floorAtomic
    : fundsAtomic !== undefined && bridgeQuote
    ? bridgeFee(fundsAtomic, bridgeQuote, toDecimals)
    : undefined
  const pricing = onL1
    ? quote.status === "loading" || gaslessQuote.status === "loading"
    : bridgeQuoting
  const lastFeeAtomic = state.lastFee?.route === routeKey ? state.lastFee.fee : undefined
  const staleFeeAtomic = pricing && feeAtomic === undefined ? lastFeeAtomic : undefined
  const belowFee =
    fundsAtomic !== undefined &&
    (onL1 ? feeAtomic !== undefined && fundsAtomic <= feeAtomic : underFixed || bridgeBelow)
  const floorFeeAtomic = onL1 ? feeAtomic : bridgeFloorAtomic
  const wholeAtomic = feeAtomic === undefined ? undefined : feeAtomic + (onL1 ? topUp : 0n)
  const reviewFeeAtomic = onL1 ? quote.fee?.floorAtomic : feeAtomic
  const receivedAtomic = belowFee
    ? 0n
    : onL1
    ? coin === "DAI"
      ? fundsAtomic !== undefined && feeAtomic !== undefined
        ? fundsAtomic - feeAtomic
        : undefined
      : gaslessQuote.status === "ready"
      ? gaslessQuote.estimate?.amountOut
      : undefined
    : bridgeQuote?.proverTip === pricedTip
    ? bridgeQuote.minReceived
    : undefined
  const committed: FreshQuote | undefined =
    onL1 && quote.status === "ready" && quote.fee && quote.estimate && receivedAtomic !== undefined
      ? {
          ...quote.estimate,
          amountOut: receivedAtomic,
          relayerTip: quote.fee.swapRelayerTip,
          floorAtomic: quote.fee.floorAtomic,
          proverTip: quote.fee.proverTip,
        }
      : undefined

  const guessFrom = (toAtomic: bigint): bigint => {
    const fee = feeAtomic ?? lastFeeAtomic ?? fixedBridgeFee ?? 0n
    if (coin !== "ETH") return toAtomic * 10n ** BigInt(DEFAULT_DECIMALS - toDecimals) + fee
    if (!receivedAtomic || fundsAtomic === undefined || feeAtomic === undefined)
      return asks.balanceAtomic > 0n ? asks.balanceAtomic : 1000n * 10n ** BigInt(DEFAULT_DECIMALS)
    return (toAtomic * (fundsAtomic - feeAtomic)) / receivedAtomic + fee
  }

  const problem: LimitProblem | undefined =
    burnAtomic !== undefined ? withdrawalLimitProblem(burnAtomic, txAmountCap) : undefined
  const overspent = exceedsBalance(wallet, burnAtomic)
  const tipInFee = onL1 ? quote.fee?.proverTip ?? 0n : 0n
  const chipFits = (gas: bigint) => (fundsAtomic ?? 0n) + gas + topUp <= asks.balanceAtomic

  const covers =
    !onL1 && offer && fundsAtomic !== undefined && bridgeQuote
      ? fundsAtomic > bridgeQuote.withdrawalFee + bridgeQuote.withdrawalRelayerTip + offer.proverTip
      : undefined
  const blocked = !!offer && !settled && covers === false
  const proverTip = asks.speed === "faster" && offer && !settled && !blocked ? offer.proverTip : 0n
  const fast = proverTip > 0n || settled
  const etaSeconds = offer
    ? fast
      ? offer.tippedEtaSeconds
      : offer.standardEtaSeconds
    : quotes.eta?.standardSeconds
  const etaMinutes =
    etaSeconds === undefined
      ? undefined
      : Math.max(1, Math.round(etaSeconds / 60)) + (onL1 ? 0 : route?.chain.etaMinutes ?? 0)
  const arrivesIn = onL1 ? etaMinutes : undefined

  const priced = onL1
    ? committed !== undefined &&
      quote.fee?.proverTip === proverTip &&
      (gasAtomic === 0n || gasTopUp !== undefined)
    : !!bridgeQuote && !bridgeQuoting && bridgeQuote.proverTip === proverTip
  const ethOnContract = quotes.contract && coin === "ETH"
  const onContract = quotes.contract
  const valid =
    wallet.readThisSession &&
    fundsAtomic !== undefined &&
    fundsAtomic > 0n &&
    !belowFee &&
    receivedAtomic !== undefined &&
    priced &&
    !quotes.speedLoading &&
    !problem &&
    !overspent &&
    !ethOnContract &&
    quotes.cleared

  const bridgeChoice =
    !onL1 && route && bridgeQuote && bridgeQuote.proverTip === proverTip
      ? { chain: route.chain, token: coin as BridgeOutToken, quote: bridgeQuote, proverTip }
      : undefined

  const plan = (): WithdrawPlan | undefined => {
    const { chosen } = state
    if (!chosen || fundsAtomic === undefined || burnAtomic === undefined) return undefined
    if (receivedAtomic === undefined) return undefined
    const base = {
      recipient: chosen.recipient,
      name: chosen.name,
      provenance: chosen.provenance,
      chainId: asks.chainId,
      coin,
      amountAtomic: fundsAtomic,
      gasAtomic,
      burnAtomic,
      receivedAtomic,
      receivedDecimals: toDecimals,
      speed: fast ? ("faster" as const) : ("standard" as const),
      proverTip,
      etaMinutes,
    }
    if (onL1 && committed)
      return {
        ...base,
        route: { kind: direct ? "direct" : "swap", quote: committed },
        fresh: gasAtomic > 0n || quotes.fresh,
      }
    if (bridgeChoice)
      return {
        ...base,
        route: {
          kind: "bridge",
          choice: {
            chain: bridgeChoice.chain,
            token: bridgeChoice.token,
            quote: bridgeChoice.quote,
          },
        },
        fresh: false,
      }
    return undefined
  }

  return {
    ...asks,
    asset,
    direct,
    gasTopUp,
    topUp,
    topUpPending,
    burnAtomic,
    committed,
    fixedBridgeFee,
    bridgeAsk: ask,
    bridgeQuote,
    bridgeBelow,
    bridgeFailed,
    bridgeFloorAtomic,
    feeAtomic,
    pricing,
    staleFeeAtomic,
    belowFee,
    floorFeeAtomic,
    wholeAtomic,
    reviewFeeAtomic,
    receivedAtomic,
    guessFrom,
    problem,
    overspent,
    tipInFee,
    chipFits,
    covers,
    blocked,
    proverTip,
    fast,
    etaSeconds,
    etaMinutes,
    arrivesIn,
    priced,
    ethOnContract,
    onContract,
    valid,
    bridgeChoice,
    plan,
  }
}

export type WithdrawQuoteView = ReturnType<typeof selectWithdrawQuote>
