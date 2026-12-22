import {
  BaseError,
  erc20Abi,
  HttpRequestError,
  isAddressEqual,
  LimitExceededRpcError,
  parseUnits,
  TimeoutError,
  type Address,
  type Chain,
  type Hex,
  type PublicClient,
  type Transport,
  formatUnits,
  zeroAddress,
} from "viem"
import {
  AcrossBridgeIn,
  bridgeFillIn,
  decimalPlaces,
  isDecimalAmount,
  isNativeEth,
  WalletError,
  type AcrossContracts,
  type BridgeInDepositLookup,
  type BridgeInProvider,
  type BridgeInQuote,
  type BridgeInQuoteRequest,
  type BridgeFillDetector,
  type FillReader,
  type ReceiptLog,
  type OriginChain,
  type QueryFactory,
  type Service,
  type TokenDecimals,
  type UsdValuation,
  type DepositTokenOption,
  type DepositAdmission,
  type Page,
  admitDeposit,
  creditsExactly,
} from "@obsidion/front-core/headless"
import { assetAmount, coinFigure, countsInOwnUnits, usdFigure } from "../../format"
import { bridgeLandsInvested } from "../../deposit/bridgeInView"
import { groupedCents } from "../../groupedCents"

export interface OriginToken {
  symbol: string
  label?: string
  address?: string
  comingSoon?: boolean
}

export interface BridgeChain {
  chainId: number
  in: readonly OriginToken[]
  contracts?: readonly string[]
}

export interface BridgeProfile {
  apiUrl: string
  multicallHandler?: string
  chains: readonly BridgeChain[]
}

export interface BridgeConfig {
  features: { across?: BridgeProfile }
}

export interface BridgeRoute<C extends BridgeChain = BridgeChain> {
  chain: C
  tokens: OriginToken[]
}

type LabeledToken = { symbol: string; label?: string }

export function bridgeTokenLabel(
  config: {
    features: {
      across?: {
        chains: readonly {
          chainId: number
          in?: readonly LabeledToken[]
          out?: readonly LabeledToken[]
        }[]
      }
    }
  },
  direction: "in" | "out",
  chainId: number | undefined,
  symbol: string,
): string {
  const chain = config.features.across?.chains.find((c) => c.chainId === chainId)
  return chain?.[direction]?.find((t) => t.symbol === symbol)?.label ?? symbol
}

export const tokenAddress = (token: OriginToken): Address =>
  "address" in token ? (token.address as Address) : zeroAddress

export const isNativeToken = (address: Address) => isAddressEqual(address, zeroAddress)

export type BridgeInvested = readonly DepositTokenOption[] | "pending" | "failed"

export function bridgeRoutes<C extends BridgeChain>(
  bridge: { chains: readonly C[] },
  coins: DepositTokenOption[],
  { sameToken = false, invested = [] }: { sameToken?: boolean; invested?: BridgeInvested } = {},
): BridgeRoute<C>[] {
  return bridge.chains
    .map((chain) => ({
      chain,
      tokens: chain.in.filter((t) => {
        if (bridgeLandingWaits(t, invested)) return true
        const landing = bridgeLanding(coins, t, invested)
        return landing && (!sameToken || landing.symbol === t.symbol)
      }),
    }))
    .filter((route) => route.tokens.some((t) => !t.comingSoon))
}

export function bridgeFeeUsd(
  bridged: { fee: bigint; inputAmount: bigint; outputAmount: bigint; feeUsd?: string },
  outputDecimals: number,
): string | undefined {
  return bridged.feeUsd ?? bridgeUsdValue(bridged, bridged.fee, outputDecimals)
}

export function bridgeDollarFee(
  quote: Pick<BridgeInQuote, "outputAmount">,
  charged: bigint,
  inDecimals: number,
  outDecimals: number,
): string {
  const lost =
    parseUnits(formatUnits(charged, inDecimals), 18) -
    parseUnits(formatUnits(quote.outputAmount, outDecimals), 18)
  return formatUnits(lost > 0n ? lost : 0n, 18)
}

export function bridgeUsdValue(
  bridged: { fee: bigint; inputAmount: bigint; outputAmount: bigint },
  atomic: bigint,
  outputDecimals: number,
): string | undefined {
  const landed = bridgeLandedValue(bridged, atomic)
  return landed === undefined ? undefined : formatUnits(landed, outputDecimals)
}

function bridgeLandedValue(
  bridged: { fee: bigint; inputAmount: bigint; outputAmount: bigint },
  atomic: bigint,
): bigint | undefined {
  const sent = bridged.inputAmount - bridged.fee
  if (sent <= 0n) return undefined
  return (atomic * bridged.outputAmount) / sent
}

function bridgeCoinFees(
  quote: Pick<BridgeInQuote, "fee" | "inputAmount" | "outputAmount">,
  depositFeeAtomic: bigint,
): { bridge: bigint; deposit: bigint; whole: bigint } {
  const bridge = bridgeLandedValue(quote, quote.fee) ?? 0n
  return { bridge, deposit: depositFeeAtomic, whole: bridge + depositFeeAtomic }
}

export function bridgeValuation(
  quote: Pick<BridgeInQuote, "fee" | "inputAmount" | "outputAmount">,
  landing: UsdValuation | undefined,
  inDecimals: number,
  outDecimals: number,
): UsdValuation | undefined {
  const sent = quote.inputAmount - quote.fee
  if (!landing || sent <= 0n || quote.outputAmount <= 0n) return undefined
  const { numerator, denominator } = landing.usdPerToken
  return {
    source: `bridge-quote:${landing.source}`,
    usdPerToken: {
      numerator: numerator * quote.outputAmount * 10n ** BigInt(inDecimals),
      denominator: denominator * sent * 10n ** BigInt(outDecimals),
    },
  }
}

export function bridgeInputFor(
  quote: Pick<BridgeInQuote, "fee" | "inputAmount" | "outputAmount">,
  landed: bigint,
): bigint | undefined {
  const sent = quote.inputAmount - quote.fee
  if (sent <= 0n || quote.outputAmount <= 0n) return undefined
  return (landed * sent) / quote.outputAmount + quote.fee
}

export function bridgeReceived(minimum: bigint, typedTo: bigint | undefined): bigint {
  return typedTo !== undefined && minimum >= typedTo ? typedTo : minimum
}

export function bridgeDepositFee(
  landing: { symbol: string; decimals: number },
  depositFee: string,
) {
  const fee = parseUnits(depositFee, landing.decimals)
  return {
    atomic: fee,
    arriving: (landed: bigint) => {
      const atomic = landed > fee ? landed - fee : 0n
      return {
        atomic,
        amount: countsInOwnUnits(landing.symbol)
          ? assetAmount(atomic, landing.decimals, landing.symbol)
          : groupedCents(formatUnits(atomic, landing.decimals)) ?? "0",
        symbol: landing.symbol,
      }
    },
    needed: (target: bigint) => target + fee,
  }
}

export const addDollars = (a: string, b: string) =>
  formatUnits(parseUnits(a, 18) + parseUnits(b, 18), 18)

const BRIDGE_CARRIED: readonly string[] = ["USDC", "USDT"]

const BRIDGE_INVESTED: readonly string[] = ["ETH"]

const investsAsItself = (token: Pick<OriginToken, "symbol" | "address">) =>
  !token.address && BRIDGE_INVESTED.includes(token.symbol)

export const bridgeLandingWaits = (
  token: Pick<OriginToken, "symbol" | "address"> | undefined,
  invested: BridgeInvested,
) => typeof invested === "string" && !!token && investsAsItself(token)

export const bridgeLanding = (
  coins: readonly DepositTokenOption[],
  token: Pick<OriginToken, "symbol" | "address"> | undefined,
  invested: BridgeInvested = [],
) => {
  if (!token || bridgeLandingWaits(token, invested)) return undefined
  const { symbol } = token
  const investing =
    investsAsItself(token) && typeof invested !== "string"
      ? invested.find((c) => c.symbol === symbol)
      : undefined
  return (
    investing ??
    (BRIDGE_CARRIED.includes(symbol) ? coins.find((c) => c.symbol === symbol) : undefined) ??
    coins.find((c) => c.symbol === "USDC")
  )
}

export function bridgeOutput(landing: Pick<DepositTokenOption, "address" | "settlesIn">): {
  token: Address
  filled: Address
} {
  return isNativeEth(landing.address)
    ? { token: zeroAddress, filled: landing.settlesIn as Address }
    : { token: landing.address as Address, filled: landing.address as Address }
}

export const bridgeCredit = (
  coins: readonly DepositTokenOption[],
  landing: DepositTokenOption | undefined,
) =>
  landing && {
    coin: coins.find((c) => isAddressEqual(c.address, landing.settlesIn)) ?? landing,
    approx: !creditsExactly(landing),
  }

export function bridgeLandingView(
  landing: DepositTokenOption | undefined,
  investTokens: readonly string[],
): {
  investing: boolean
  ownUnits: boolean
  exactCredit: boolean
  output?: { token: Address; filled: Address; filledAs?: Address }
} {
  if (!landing) return { investing: false, ownUnits: false, exactCredit: true }
  const { token, filled } = bridgeOutput(landing)
  return {
    investing: bridgeLandsInvested(filled, investTokens),
    ownUnits: countsInOwnUnits(landing.symbol),
    exactCredit: creditsExactly(landing),
    output: { token, filled, ...(filled !== token && { filledAs: filled }) },
  }
}

export const isUnreachable = (e: unknown) =>
  e instanceof BaseError &&
  !!e.walk(
    (c) =>
      c instanceof HttpRequestError ||
      c instanceof TimeoutError ||
      c instanceof LimitExceededRpcError,
  )

export function bridgeSize({
  amount,
  side,
  fixedAmount,
  maxed,
  balance,
  inDecimals,
  outDecimals,
  needed,
  originSwap = false,
  rate,
}: {
  amount: string
  side: "from" | "to"
  fixedAmount?: string
  maxed: boolean
  balance?: bigint
  inDecimals?: number
  outDecimals: number
  needed?: (amount: bigint) => bigint | undefined
  originSwap?: boolean
  rate?: Pick<BridgeInQuote, "fee" | "inputAmount" | "outputAmount">
}) {
  const toTyped = fixedAmount === undefined && side === "to"
  const inLanding = fixedAmount !== undefined || toTyped
  const exactOutput = fixedAmount !== undefined || (toTyped && !originSwap)
  const sendsAll = maxed && !inLanding && balance !== undefined
  const decimals = inLanding ? outDecimals : inDecimals
  const atomic =
    amount && decimals !== undefined && isDecimalAmount(amount) && decimalPlaces(amount) <= decimals
      ? parseUnits(amount, decimals)
      : 0n
  const typed = sendsAll ? balance : atomic > 0n ? atomic : undefined
  const output = toTyped && typed && needed ? needed(typed) : typed
  const input = !inLanding
    ? typed
    : exactOutput || !output
    ? undefined
    : rate
    ? bridgeInputFor(rate, output)
    : inDecimals !== undefined
    ? rateProbe(inDecimals, balance)
    : undefined
  const request =
    !typed || inDecimals === undefined
      ? undefined
      : exactOutput
      ? output
        ? { outputAmount: output }
        : undefined
      : input
      ? { inputAmount: input }
      : undefined
  return { toTyped, exactOutput, sendsAll, decimals, typed, output, request }
}

function rateProbe(inDecimals: number, balance?: bigint) {
  const one = 10n ** BigInt(inDecimals)
  return balance !== undefined && balance > 0n && balance < one ? balance : one
}

export const bridgeCharged = (
  quote: Pick<BridgeInQuote, "inputAmount" | "maxInputAmount">,
  request: boolean,
) => (request ? quote.maxInputAmount : quote.inputAmount)

export function bridgeMinimum(
  landing: Pick<DepositTokenOption, "decimals"> | undefined,
  { fixed, investing }: { fixed: boolean; investing: boolean },
): bigint {
  return fixed || !landing || investing ? 0n : parseUnits("1", landing.decimals)
}

export function bridgeAdmission(
  quote: Pick<
    BridgeInQuote,
    "expectedOutputAmount" | "inputAmount" | "maxInputAmount" | "fee" | "outputAmount"
  >,
  landing: DepositTokenOption,
  o: {
    fixed: boolean
    investing: boolean
    depositFeeAtomic: bigint
    txAmountCap?: bigint
    inDecimals: number
    outDecimals: number
    valuation?: UsdValuation
  },
): DepositAdmission {
  return admitDeposit(
    {
      token: landing,
      depositFeeAtomic: o.depositFeeAtomic,
      txAmountCap: o.txAmountCap,
      minimumAtomic: bridgeMinimum(landing, o),
    },
    {
      landedAtomic: quote.expectedOutputAmount,
      ...(!o.investing && {
        gross: {
          atomic: bridgeCharged(quote, o.fixed),
          decimals: o.inDecimals,
          valuation: bridgeValuation(quote, o.valuation, o.inDecimals, o.outDecimals),
        },
      }),
    },
  )
}

export function bridgeOwnUnitsFigures(
  quote: Pick<BridgeInQuote, "fee" | "inputAmount" | "maxInputAmount" | "outputAmount">,
  o: {
    fixed: boolean
    depositFeeAtomic: bigint
    landing: { symbol: string; decimals: number }
    origin: { symbol: string; label?: string; decimals: number }
  },
): { bridge: string; deposit: string; whole: string; total: string } {
  const fees = bridgeCoinFees(quote, o.depositFeeAtomic)
  const figure = (atomic: bigint) => coinFigure(atomic, o.landing.decimals, o.landing.symbol)
  return {
    bridge: figure(fees.bridge),
    deposit: figure(fees.deposit),
    whole: figure(fees.whole),
    total: coinFigure(
      bridgeCharged(quote, o.fixed),
      o.origin.decimals,
      o.origin.symbol,
      o.origin.label,
    ),
  }
}

export function bridgeRefusedFee({
  refused,
  typed,
  output,
  exactOutput,
  dollars,
  inDecimals,
  outDecimals,
  rate,
  symbol,
  label,
  depositFee,
  landing,
}: {
  refused: { amount: bigint; fee: bigint } | undefined
  typed: bigint | undefined
  output: bigint | undefined
  exactOutput: boolean
  dollars: boolean
  inDecimals: number
  outDecimals: number
  rate?: BridgeInQuote
  symbol: string
  label?: string
  depositFee: string
  landing?: string
}): string | undefined {
  if (!refused || !typed || refused.amount === 0n) return undefined
  const share = (atomic: bigint) => (atomic * refused.fee) / refused.amount
  if (landing) {
    const landed = exactOutput
      ? share(output ?? typed)
      : rate && bridgeLandedValue(rate, share(typed))
    return landed === undefined
      ? coinFigure(share(typed), inDecimals, symbol, label)
      : coinFigure(landed + parseUnits(depositFee, outDecimals), outDecimals, landing)
  }
  const whole = (usd: string) => usdFigure(addDollars(usd, depositFee))
  if (exactOutput) return whole(formatUnits(share(output ?? typed), outDecimals))
  if (dollars) return whole(formatUnits(share(typed), inDecimals))
  const usd = rate && bridgeUsdValue(rate, share(typed), outDecimals)
  return usd !== undefined ? whole(usd) : coinFigure(share(typed), inDecimals, symbol, label)
}

export const preferredBridgeChain = <T extends { chainId: number }>(
  chains: readonly T[],
  l1ChainId: number,
) => chains.find((chain) => chain.chainId !== l1ChainId)

export function firstDepositNetwork({
  intent,
  networks,
  l1ChainId,
  lastNetwork,
  walletChainId,
}: {
  intent?: "wallet" | "address" | "bridge"
  networks: readonly { chainId: number }[]
  l1ChainId: number
  lastNetwork?: number
  walletChainId?: number
}): number {
  if (intent === "address") return l1ChainId
  const offered = (id: number | undefined) => networks.find((n) => n.chainId === id)?.chainId
  const wallet = intent === "wallet" ? offered(walletChainId) : undefined
  if (wallet !== undefined) return wallet
  const remembered = offered(lastNetwork)
  if (intent !== "bridge") return remembered ?? l1ChainId
  if (remembered !== undefined && remembered !== l1ChainId) return remembered
  return preferredBridgeChain(networks, l1ChainId)?.chainId ?? l1ChainId
}

export function bridgeInSource(
  config: BridgeConfig,
  decimals: TokenDecimals,
  fake?: BridgeInProvider,
): { provider: BridgeInProvider | null; deposits: BridgeInDepositLookup | null } {
  const bridge = config.features.across
  if (!bridge) return { provider: null, deposits: null }
  if (fake) return { provider: fake, deposits: null }
  const contracts: AcrossContracts = {
    origin: new Map(
      bridge.chains.map((chain) => [chain.chainId, (chain.contracts ?? []) as Address[]]),
    ),
    bridged: new Map(
      bridge.chains.map((chain) => [
        chain.chainId,
        new Map(
          chain.in.flatMap((t) => ("address" in t ? [[t.symbol, t.address as Address]] : [])),
        ),
      ]),
    ),
    ...(bridge.multicallHandler && { multicallHandler: bridge.multicallHandler as Address }),
  }
  const across = new AcrossBridgeIn(bridge.apiUrl, contracts, decimals)
  return { provider: across, deposits: across }
}

export interface OriginTokenFacts {
  symbol: string
  decimals: number
}

export const ALLOWANCE_POLL_MS = 4_000

export function bridgeInQueries(
  query: QueryFactory,
  deps: {
    client: (chainId: number) => PublicClient<Transport, Chain>
    origin: Pick<OriginChain, "token">
    provider: Service<BridgeInProvider | null>
    loaders?: {
      originBalance?: (chainId: number, token: Address, account: Address) => Promise<bigint>
      originToken?: (chainId: number, token: Address) => Promise<OriginTokenFacts>
      bridgeInQuote?: (request: BridgeInQuoteRequest) => Promise<BridgeInQuote>
    }
  },
) {
  const { client, origin, provider, loaders = {} } = deps
  const needs = { provider }
  return {
    originBalance: query<[number, Address, Address], bigint>("originBalance", {
      load: (chainId, token, account) =>
        loaders.originBalance
          ? loaders.originBalance(chainId, token, account)
          : isNativeToken(token)
          ? client(chainId).getBalance({ address: account })
          : client(chainId).readContract({
              address: token,
              abi: erc20Abi,
              functionName: "balanceOf",
              args: [account],
            }),
      stale: 0,
    }),
    originAllowance: query<[number, Address, Address, Address], bigint>("originAllowance", {
      load: (chainId, token, owner, spender) =>
        client(chainId).readContract({
          address: token,
          abi: erc20Abi,
          functionName: "allowance",
          args: [owner, spender],
        }),
      poll: ALLOWANCE_POLL_MS,
    }),
    originToken: query<[number, Address], OriginTokenFacts>("originToken", {
      load: async (chainId, token) => {
        if (loaders.originToken) return loaders.originToken(chainId, token)
        if (isNativeToken(token)) {
          const { symbol, decimals } = client(chainId).chain.nativeCurrency
          return { symbol, decimals }
        }
        return origin.token(chainId, token)
      },
    }),
    bridgeInQuote: query<[BridgeInQuoteRequest], BridgeInQuote, typeof needs>("bridgeInQuote", {
      needs,
      load: async (request, _signal, { provider: bridge }) => {
        if (loaders.bridgeInQuote) return loaders.bridgeInQuote(request)
        if (!bridge) throw new WalletError("invariant", "No bridge to quote")
        return bridge.quote(request)
      },
      stale: 0,
    }),
  }
}

export function bridgeBelowFee(e: unknown): { amount: bigint; fee: bigint } | undefined {
  if (!(e instanceof WalletError) || e.code !== "bridge.belowFee") return undefined
  const { amount, fee } = e.data ?? {}
  return amount && fee ? { amount: BigInt(amount), fee: BigInt(fee) } : undefined
}

export function listedBridgeSymbol(
  config: BridgeConfig,
  chainId: number,
  token: Address,
): string | undefined {
  const chain = config.features.across?.chains.find((c) => c.chainId === chainId)
  return chain?.in.find((t) => isAddressEqual(tokenAddress(t), token))?.symbol
}

export function fillReader(
  client: Pick<PublicClient, "getTransactionReceipt">,
  detectors: readonly BridgeFillDetector[],
): FillReader {
  return {
    fill: async (hash, recipient) =>
      bridgeFillIn(detectors, (await client.getTransactionReceipt({ hash })).logs, recipient),
  }
}

export function bridgeFills(
  page: Pick<Page, "chain" | "query">,
  detectors: readonly BridgeFillDetector[],
): FillReader | undefined {
  if (detectors.length === 0) return undefined
  const logs = page.query<[Hex], readonly ReceiptLog[]>("fundingReceiptLogs", {
    load: async (hash) => (await page.chain.l1Client().getTransactionReceipt({ hash })).logs,
  })
  return {
    fill: async (hash, recipient) => bridgeFillIn(detectors, await logs(hash).read(), recipient),
  }
}
