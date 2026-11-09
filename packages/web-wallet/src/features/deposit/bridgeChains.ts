import {
  BaseError,
  createPublicClient,
  erc20Abi,
  http,
  HttpRequestError,
  isAddressEqual,
  LimitExceededRpcError,
  parseUnits,
  TimeoutError,
  TransactionNotFoundError,
  TransactionReceiptNotFoundError,
  type Address,
  type PublicClient,
  formatUnits,
  zeroAddress,
} from "viem"
import {
  acrossFillIn,
  AcrossBridgeIn,
  createBridgeIn,
  WalletError,
  type BridgeInDepositLookup,
  type BridgeInProvider,
  type BridgeInQuote,
  type BridgeInQuoteRequest,
  type FillReader,
  type OriginChain,
  type QueryFactory,
} from "@obsidion/front-core"
import type { ConfigBridge, ConfigBridgeChain } from "@obsidion/config-client"
import type { WebWalletConfig } from "../../config/env"
import { l1PublicClient } from "../../config/oxideTuple"
import { isDemoMode } from "../../dev/demoFlag"
import { amountError, usdFigure } from "../../ui/format"
import { coinFigure } from "../../ui/coinDecimals"
import { groupedCents } from "../../ui/groupedCents"
import { bridgeChainFor, profileBridge } from "../../session/walletChains"
import type { DepositTokenOption } from "../sipa/loadDepositFacts"

export { bridgeChainFor, profileBridge }

export type OriginToken = ConfigBridgeChain["in"][number]

/** A chain a wallet can bridge in from, with the tokens it lists there. */
export interface BridgeRoute {
  chain: ConfigBridgeChain
  tokens: OriginToken[]
}

/** The token's contract; a chain's gas token is the zero address, as Across takes it. */
export const tokenAddress = (token: OriginToken): Address =>
  "address" in token ? (token.address as Address) : zeroAddress

export const isNativeToken = (address: Address) => isAddressEqual(address, zeroAddress)

/**
 * The chains a bridge-in can start from, in profile order: a chain lists its tokens, its gas token
 * among them, and needs one it can bridge now. None when no L1 coin is the landing one.
 */
export function bridgeRoutes(bridge: ConfigBridge, landing: DepositTokenOption | undefined) {
  if (!landing) return []
  return bridge.chains
    .map((chain) => ({
      chain,
      tokens: chain.in,
    }))
    .filter((route) => route.tokens.some((t) => !t.comingSoon))
}

/**
 * A bridge-in's fee in dollars, decimal: the provider's price, else the quote's own rate into the
 * dollar coin it lands as. Amounts are base units; `outputDecimals` is the landing coin's.
 */
export function bridgeFeeUsd(
  bridged: { fee: bigint; inputAmount: bigint; outputAmount: bigint; feeUsd?: string },
  outputDecimals: number,
): string | undefined {
  return bridged.feeUsd ?? bridgeUsdValue(bridged, bridged.fee, outputDecimals)
}

/**
 * A dollar coin's bridge fee in dollars, decimal: what the wallet is `charged` less what lands, both
 * read 1:1 as dollars, so From less the fee is what lands.
 */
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

/** `atomic` of a bridge-in's origin coin in dollars, decimal, at the quote's own rate. */
export function bridgeUsdValue(
  bridged: { fee: bigint; inputAmount: bigint; outputAmount: bigint },
  atomic: bigint,
  outputDecimals: number,
): string | undefined {
  const sent = bridged.inputAmount - bridged.fee
  if (sent <= 0n) return undefined
  return formatUnits((atomic * bridged.outputAmount) / sent, outputDecimals)
}

/**
 * The deposit fee the sweep keeps from a bridge-in's landing, `depositFee` decimal in the landing
 * coin: what reaches the private funds for what lands, and what must land for `target` to.
 */
export function bridgeDepositFee(
  landing: { symbol: string; decimals: number },
  depositFee: string,
) {
  const fee = parseUnits(depositFee, landing.decimals)
  return {
    /** The fee in the landing coin's base units. */
    atomic: fee,
    arriving: (landed: bigint) => ({
      amount: groupedCents(formatUnits(landed > fee ? landed - fee : 0n, landing.decimals)) ?? "0",
      symbol: landing.symbol,
    }),
    needed: (target: bigint) => target + fee,
  }
}

/** Decimal dollar amounts added, to 18 places. */
export const addDollars = (a: string, b: string) =>
  formatUnits(parseUnits(a, 18) + parseUnits(b, 18), 18)

/** The L1 coin every bridge-in lands as: the one the sweep deposits unswapped. */
export const bridgeLanding = (coins: DepositTokenOption[]) =>
  coins.find((c) => !c.swapped && c.address.toLowerCase() === c.settlesIn.toLowerCase())

/** An RPC that refused, rate-limited or timed out a read. */
export const isUnreachable = (e: unknown) =>
  e instanceof BaseError &&
  !!e.walk(
    (c) =>
      c instanceof HttpRequestError ||
      c instanceof TimeoutError ||
      c instanceof LimitExceededRpcError,
  )

/**
 * What a bridge-in quotes for the typed amount. A request fixes what lands. Typed in From, the
 * amount leaves the wallet, fee included; typed in To, it reaches the private balance and the quote
 * asks for what must land for that. MAX sends the whole balance.
 */
export function bridgeSize({
  amount,
  side,
  fixedAmount,
  maxed,
  balance,
  inDecimals,
  outDecimals,
  needed,
}: {
  amount: string
  side: "from" | "to"
  fixedAmount?: string
  maxed: boolean
  balance?: bigint
  inDecimals: number
  outDecimals: number
  /** What must land for `amount` to reach the private balance; unknown until the fee is. */
  needed?: (amount: bigint) => bigint | undefined
}) {
  const toTyped = fixedAmount === undefined && side === "to"
  const exactOutput = fixedAmount !== undefined || toTyped
  const sendsAll = maxed && !exactOutput && balance !== undefined
  const error = amountError(amount, exactOutput ? outDecimals : inDecimals)
  const n = amount && !error ? Number(amount) : NaN
  const typed = sendsAll
    ? balance
    : Number.isFinite(n) && n > 0
    ? parseUnits(amount, exactOutput ? outDecimals : inDecimals)
    : undefined
  const output = toTyped && typed && needed ? needed(typed) : typed
  const request =
    typed && output ? (exactOutput ? { outputAmount: output } : { inputAmount: typed }) : undefined
  return { toTyped, exactOutput, sendsAll, error, typed, output, request }
}

/**
 * The most a quote charges the wallet. A request pays its exact amount, so the bridge may pull up
 * to its slippage; a deposit sends its quote's input exactly.
 */
export const bridgeCharged = (
  quote: Pick<BridgeInQuote, "inputAmount" | "maxInputAmount">,
  request: boolean,
) => (request ? quote.maxInputAmount : quote.inputAmount)

/**
 * The whole fee an amount Across refuses would pay, as a figure: the typed amount times their ratio
 * plus `depositFee`, in dollars at the landing coin or `rate`'s, else the bridge's share alone in the
 * origin coin.
 */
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
  depositFee,
}: {
  refused: { amount: bigint; fee: bigint } | undefined
  typed: bigint | undefined
  output: bigint | undefined
  exactOutput: boolean
  /** The origin coin is a dollar coin. */
  dollars: boolean
  inDecimals: number
  outDecimals: number
  /** The last quote, for its rate into the landing coin. */
  rate?: BridgeInQuote
  symbol: string
  /** The deposit fee, decimal in the landing coin, a dollar coin. */
  depositFee: string
}): string | undefined {
  if (!refused || !typed || refused.amount === 0n) return undefined
  const share = (atomic: bigint) => (atomic * refused.fee) / refused.amount
  const whole = (usd: string) => usdFigure(addDollars(usd, depositFee))
  if (exactOutput) return whole(formatUnits(share(output ?? typed), outDecimals))
  if (dollars) return whole(formatUnits(share(typed), inDecimals))
  const usd = rate && bridgeUsdValue(rate, share(typed), outDecimals)
  return usd !== undefined ? whole(usd) : coinFigure(formatUnits(share(typed), inDecimals), symbol)
}

/** Where bridging opens: the profile's first chain that is not the L1. */
export const preferredBridgeChain = <T extends { chainId: number }>(
  chains: readonly T[],
  l1ChainId: number,
) => chains.find((chain) => chain.chainId !== l1ChainId)

/**
 * The deposit flow's first network, never a coin. An address deposits on the L1. A wallet's flow
 * opens on the wallet's chain where offered. Then the last network picked here (never the L1 for a
 * bridge), the preferred bridge chain, the L1.
 */
export function firstDepositNetwork({
  intent,
  networks,
  l1ChainId,
  lastNetwork,
  walletChainId,
}: {
  intent?: "wallet" | "address" | "bridge"
  /** The L1 first, then the bridge chains in profile order. */
  networks: readonly { chainId: number }[]
  l1ChainId: number
  lastNetwork?: number
  /** The connected wallet's chain. */
  walletChainId?: number
}): number {
  if (intent === "address") return l1ChainId
  const offered = (id: number | undefined) => networks.find((n) => n.chainId === id)?.chainId
  const wallet = intent === "wallet" ? offered(walletChainId) : undefined
  const remembered =
    intent === "bridge" && lastNetwork === l1ChainId ? undefined : offered(lastNetwork)
  return wallet ?? remembered ?? preferredBridgeChain(networks, l1ChainId)?.chainId ?? l1ChainId
}

/** The bridge provider `config` names, when this build speaks it. */
export function bridgeInProvider(
  config: Pick<WebWalletConfig, "bridge">,
): BridgeInProvider | undefined {
  const bridge = profileBridge(config)
  if (!bridge) return undefined
  // Dev demo: quotes and fills with no provider behind them.
  if (import.meta.env.DEV && isDemoMode())
    return createBridgeIn({
      provider: "fake",
      fill: async (hash) => (hash === DEMO_PENDING_BRIDGE_IN ? undefined : DEMO_FILL),
    })
  return createBridgeIn({ provider: "across", apiUrl: bridge.apiUrl })
}
/** A wallet's balance of an origin token, and the token's decimals, on the origin chain's RPC. */
export function originReads(query: QueryFactory) {
  const reader = (chain: ConfigBridgeChain) =>
    createPublicClient({ chain: bridgeChainFor(chain), transport: http() })
  return {
    balance: query<[ConfigBridgeChain, Address, Address], bigint>("originBalance", {
      load: (chain, token, account) =>
        isNativeToken(token)
          ? reader(chain).getBalance({ address: account })
          : reader(chain).readContract({
              address: token,
              abi: erc20Abi,
              functionName: "balanceOf",
              args: [account],
            }),
      stale: 0,
    }),
    decimals: query<[ConfigBridgeChain, Address], number>("originDecimals", {
      load: (chain, token) =>
        reader(chain).readContract({ address: token, abi: erc20Abi, functionName: "decimals" }),
    }),
  }
}

/** A bridge-in quote's answer: the quote, or the refusal or failure it came back with. */
export type BridgeInAnswer =
  | { quote: BridgeInQuote; error?: undefined }
  | { quote?: undefined; error: unknown }

/** `provider`'s quote per request, read again on every lookup. */
export function bridgeInQuotes(query: QueryFactory, provider: BridgeInProvider) {
  return query<[BridgeInQuoteRequest], BridgeInAnswer>("bridgeInQuote", {
    load: (request) =>
      provider.quote(request).then(
        (quote) => ({ quote }),
        (e: unknown) => {
          console.warn("[bridge-in] quote failed", e)
          return { error: e }
        },
      ),
    stale: 0,
  })
}

/** Origin-chain reads on `chains`' RPCs. A chain not listed cannot be read. */
export function originChainReader(chains: () => readonly ConfigBridgeChain[]): OriginChain {
  const readers = new Map<number, PublicClient>()
  const on = (chainId: number) => {
    const chain = chains().find((c) => c.chainId === chainId)
    if (!chain) throw new WalletError("invariant", `No bridge chain ${chainId} to read`)
    let reader = readers.get(chainId)
    if (!reader) {
      reader = createPublicClient({ chain: bridgeChainFor(chain), transport: http() })
      readers.set(chainId, reader)
    }
    return reader
  }
  return {
    async receipt(chainId, hash) {
      try {
        return (await on(chainId).getTransactionReceipt({ hash })).status
      } catch (e) {
        if (e instanceof TransactionReceiptNotFoundError) return undefined
        throw e
      }
    },
    async nonce(chainId, hash) {
      try {
        return (await on(chainId).getTransaction({ hash })).nonce
      } catch (e) {
        if (e instanceof TransactionNotFoundError) return undefined
        throw e
      }
    },
    async head(chainId) {
      const block = await on(chainId).getBlock({ blockTag: "latest" })
      return { number: block.number, time: Number(block.timestamp) * 1000 }
    },
    minedCount: (chainId, address, blockNumber) =>
      on(chainId).getTransactionCount(
        blockNumber === undefined ? { address, blockTag: "latest" } : { address, blockNumber },
      ),
    async minedIn(chainId, blockNumber, from, nonce) {
      const block = await on(chainId).getBlock({ blockNumber, includeTransactions: true })
      const tx = block.transactions.find(
        (t) => t.from.toLowerCase() === from.toLowerCase() && t.nonce === nonce,
      )
      return tx && { hash: tx.hash, to: tx.to, input: tx.input }
    },
    async token(chainId, address) {
      const read = { address, abi: erc20Abi } as const
      const [symbol, decimals] = await Promise.all([
        on(chainId).readContract({ ...read, functionName: "symbol" }),
        on(chainId).readContract({ ...read, functionName: "decimals" }),
      ])
      return { symbol, decimals }
    },
  }
}

/** The session tracker's origin reads; the dev demo's bridge-ins have no origin call. */
export function bridgeOriginChain(config: Pick<WebWalletConfig, "bridge">): OriginChain {
  const origin = originChainReader(() => profileBridge(config)?.chains ?? [])
  if (!import.meta.env.DEV || !isDemoMode()) return origin
  return { ...origin, receipt: () => Promise.resolve(undefined) }
}

/** The profile's Across deposits by id; none in the dev demo. */
export function bridgeInDeposits(
  config: Pick<WebWalletConfig, "bridge">,
): BridgeInDepositLookup | undefined {
  const bridge = profileBridge(config)
  if (!bridge || (import.meta.env.DEV && isDemoMode())) return undefined
  return new AcrossBridgeIn(bridge.apiUrl)
}

/** The symbol the profile lists for `token` on bridge chain `chainId`. */
export function listedBridgeSymbol(
  config: Pick<WebWalletConfig, "bridge">,
  chainId: number,
  token: Address,
): string | undefined {
  const chain = profileBridge(config)?.chains.find((c) => c.chainId === chainId)
  return chain?.in.find((t) => isAddressEqual(tokenAddress(t), token))?.symbol
}

/** Reads bridge fills from funding receipts on `client`'s L1. */
export function fillReader(client: Pick<PublicClient, "getTransactionReceipt">): FillReader {
  return {
    fill: async (hash, recipient) =>
      acrossFillIn((await client.getTransactionReceipt({ hash })).logs, recipient),
  }
}

/** Bridge fills on `config`'s L1, over a client built on the first read. */
export function bridgeFills(config: WebWalletConfig): FillReader {
  let reader: FillReader | undefined
  return {
    fill: (hash, recipient) =>
      (reader ??= fillReader(l1PublicClient(config))).fill(hash, recipient),
  }
}

const DEMO_FILL = `0x${"d".repeat(64)}` as const
/** The demo's seeded bridge-in that never fills, so its pending row stays. */
export const DEMO_PENDING_BRIDGE_IN = `0x${"b1".repeat(32)}` as const
