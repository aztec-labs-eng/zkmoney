import { diagnosticText } from "@obsidion/core/errors"
import type { OxideEnvTuple } from "@obsidion/core/types"
import {
  ACROSS_INPUT_DECIMALS,
  acrossFills,
  executorRail,
  l1PublicClient,
  WalletError,
  type BridgeOutProvider,
  type ExecutorRail,
  type MultiStepExecutorReads,
  type PageChainConfig,
  type QueryFactory,
  SWAP_QUOTE_REFRESH_MS,
} from "@obsidion/front-core/headless"
import {
  ACROSS_OUT_TOKENS,
  acrossOutRoute,
  executorAcrossOutAdapters,
  fetchAcrossDepositStatus,
  quoteExecutorAcrossOut,
  quoteExecutorBridgeOut,
  type AcrossOutToken,
  type BridgeOutProviderId,
  type BridgeOutQuote,
} from "@obsidion/sdk"
import { zeroAddress, type Address, type PublicClient } from "viem"
import { fillReader } from "../deposit/bridgeChains"

/** A token a withdrawal can land on a bridge chain. */
export interface BridgeOutTokenProfile {
  symbol: string
  label?: string
  /** The ERC-20 there, or none for the chain's gas token. */
  address?: string
}

/** A chain the profile's bridge lands withdrawals on, as the bridge-out reads it. */
export interface BridgeOutChainProfile {
  chainId: number
  name: string
  etaMinutes: number
  /** The tokens a withdrawal can land there. */
  out?: readonly BridgeOutTokenProfile[]
  /** Across's SpokePool and periphery there: the contracts its fills come from. */
  contracts?: readonly string[]
}

/** The profile's bridge, as the bridge-out reads it: the provider's API and the chains it lands on. */
export interface BridgeOutProfile {
  apiUrl: string
  chains: readonly BridgeOutChainProfile[]
}

/** The page's config, as far as a bridge-out reads it: its L1 and the profile's bridge, where it names one. */
export type BridgeOutConfig = Pick<PageChainConfig, "l1Chain" | "l1RpcUrl" | "l1ChainId"> & {
  features: { across?: BridgeOutProfile }
}

/** The page's read a bridge-out makes: the executor its burn runs the route on. */
export type BridgeOutReads = MultiStepExecutorReads

/** What a page-wide bridge-out read takes: the page's config and its reads. */
export interface BridgeOutFacts {
  config: BridgeOutConfig
  chain: BridgeOutReads
}

/** A chain a withdrawal of L2 `l2Token` can land on, the bridge that carries it, and the tokens it delivers there. */
export interface BridgeOutChain {
  provider: BridgeOutProviderId
  l2Token: string
  chain: BridgeOutChainProfile
  /** Each token, at its address there; the zero address for the chain's gas coin. */
  tokens: { symbol: AcrossOutToken; label?: string; address: Address }[]
}

/**
 * The tokens of `out` a withdrawal can land on `chainId`: USDC and USDT as the ERC-20s oxide's
 * Across table names, and ETH as the gas coin of a chain Across pays it out on.
 */
export function acrossOutTokens(
  chainId: number,
  out: readonly BridgeOutTokenProfile[] | undefined,
): AcrossOutToken[] {
  return (out ?? []).flatMap((token) => {
    const symbol = ACROSS_OUT_TOKENS.find((known) => known === token.symbol)
    if (!symbol || (symbol === "ETH") !== (token.address === undefined)) return []
    return acrossOutRoute(symbol, chainId) ? [symbol] : []
  })
}

/** The bridge-out providers a page can build, in the order their routes list. */
export const BRIDGE_OUT_PROVIDERS: readonly BridgeOutProviderId[] = ["across"]

/** The executor's adapters a bridge-out's route calls. */
const BRIDGE_OUT_ADAPTERS = ["makerPsm", "curve", "across"] as const

/** The key of the one bridge whose token the route converts: DAI's. */
const BRIDGE_OUT_BRIDGE = "dai"

/**
 * The executor a burn from `tuple` bridges out through: its deployment's `MultiStepExecutor`, which
 * converts and deposits in its release and pays the fee jar, where it has the route's adapters;
 * undefined otherwise. An executor's deployment without a fee jar, or without a fee for its token,
 * refuses.
 */
export async function bridgeOutRail(
  chain: BridgeOutReads,
  tuple: OxideEnvTuple,
): Promise<ExecutorRail | undefined> {
  // The route converts DAI alone: another token sent through it would fail at the conversion.
  if (tuple.bridgeKey !== BRIDGE_OUT_BRIDGE) return undefined
  return executorRail(chain, tuple, BRIDGE_OUT_ADAPTERS)
}

/** {@link bridgeOutRail}, refusing a deployment without it. */
export async function requireBridgeOutRail(
  chain: BridgeOutReads,
  tuple: OxideEnvTuple,
): Promise<ExecutorRail> {
  const rail = await bridgeOutRail(chain, tuple)
  if (!rail) throw new WalletError("config.invalid", "No Across bridge-out for this deployment")
  return rail
}

/**
 * The Across destinations a burn from `tuple` can reach: the tokens of each chain's `out` list that
 * Across lands there, ETH only where `eth` holds, as the executor has the swap it takes.
 */
export function bridgeOutChains(
  config: Pick<BridgeOutConfig, "features">,
  tuple: Pick<OxideEnvTuple, "l2Token">,
  { eth }: { eth: boolean },
): BridgeOutChain[] {
  const bridge = config.features.across
  if (!bridge) return []
  return bridge.chains
    .map((chain) => ({
      provider: "across" as const,
      l2Token: tuple.l2Token,
      chain,
      tokens: acrossOutTokens(chain.chainId, chain.out).flatMap((symbol) => {
        if (symbol === "ETH" && !eth) return []
        const token = chain.out!.find((listed) => listed.symbol === symbol)!
        return [
          {
            symbol,
            ...(token.label !== undefined && { label: token.label }),
            address: (token.address ?? zeroAddress) as Address,
          },
        ]
      }),
    }))
    .filter((route) => route.tokens.length > 0)
}

/** Whether a rail's executor has every adapter a route from DAI to ETH calls. */
export const railLandsEth = (rail: Pick<ExecutorRail, "deployment">): boolean =>
  executorAcrossOutAdapters("DAI", "ETH").every(
    (kind) => rail.deployment.executor.adapters[kind] !== undefined,
  )

const acrossApiUrl = (config: Pick<BridgeOutConfig, "features">) => config.features.across?.apiUrl

/** A bridge-out refused as too small: `floor` is the least burn whose release pays its relayer. */
export const isBridgeBelowFloor = (e: unknown): e is WalletError & { data: { floor: string } } =>
  e instanceof WalletError && e.code === "withdraw.bridgeBelowFloor" && !!e.data?.floor

/**
 * What a refusal of too small an amount names, in DAI units: the release's tip, which oxide-client
 * checks as an escrow's, or, before that tip is priced, Across's own fee or minimum in its
 * USDC/USDT input, which leaves the tip out of the floor. oxide-client throws these as plain `Error`s, so their text is parsed
 * (vendor/oxide/yarn-project/oxide-client/src/withdraw_escrows/escrow_withdrawal.ts,
 * across_bridge.ts and across_api.ts); `bridgeFloor.test.ts` fails when that text drifts. Remove
 * once oxide-client throws typed escrow-floor errors.
 */
export function belowFloorCost(e: unknown): bigint | undefined {
  const message = e instanceof Error ? diagnosticText(e) : ""
  const tip = /^relayerTip \((\d+)\) must be below the escrow funding/.exec(message)?.[1]
  if (tip !== undefined) return BigInt(tip)
  const across =
    /below the Across minDeposit \((\d+)\)/.exec(message)?.[1] ??
    /must be above acrossFee \((\d+)\)/.exec(message)?.[1] ??
    /Bridge amount \d+ is too low to cover bridge fees (\d+)/.exec(message)?.[1]
  return across === undefined ? undefined : BigInt(across) * ACROSS_INPUT_TO_DAI
}

/** Scales Across's input units to DAI's 18 decimals. */
export const ACROSS_INPUT_TO_DAI = 10n ** BigInt(18 - ACROSS_INPUT_DECIMALS)

/** The decimals of what Across lands: the token on that chain, 18 for USDC and USDT on BNB. */
export const bridgeOutDecimals = (token: AcrossOutToken, chainId: number): number =>
  acrossOutRoute(token, chainId)?.outputDecimals ?? ACROSS_INPUT_DECIMALS

/** The least burn a bridge-out clears: the withdrawal's fee and tips, then what the bridge costs. */
export const bridgeFloor = (
  quote: { withdrawalFee: bigint; withdrawalRelayerTip: bigint; proverTip: bigint },
  bridgeCost: bigint,
): bigint => quote.withdrawalFee + quote.withdrawalRelayerTip + quote.proverTip + bridgeCost

/**
 * A bridge-out to price: `amount` DAI of L2 `l2Token`'s deployment to `token` on `chainId` over
 * `provider`, `proverTip` paid out of the burn.
 */
export interface BridgeOutAsk {
  provider: BridgeOutProviderId
  l2Token: string
  chainId: number
  token: AcrossOutToken
  amount: bigint
  proverTip: bigint
}

/**
 * A bridge-out's quote, with the withdrawal fee and tips it was priced on. The burn pays no
 * withdrawal relayer: `tip` is what the release pays.
 */
export type BridgeOutPriced = BridgeOutQuote & {
  withdrawalFee: bigint
  withdrawalRelayerTip: bigint
  proverTip: bigint
  /**
   * A route to ETH, which swaps the DAI to WETH ahead of Across: Across's fee in DAI at the quote's
   * rate, and the floors the swap carries.
   */
  toEth?: { acrossFeeSource: bigint; usdcMinOut: bigint; conversionMinOut: bigint }
}

/** A priced bridge-out, or a refusal naming the least burn that clears. */
export type BridgeOutAnswer =
  | { quote: BridgeOutPriced; below?: undefined }
  | { below: true; floor: bigint; quote?: undefined }

/**
 * What a bridge-out of `amount` DAI costs and lands, priced on L1 and with Across, on the executor
 * of `tuple`, the deployment that holds the burned token.
 */
export async function quoteBridgeOut(
  { config, chain }: BridgeOutFacts,
  tuple: OxideEnvTuple,
  args: BridgeOutAsk,
  price = quoteExecutorBridgeOut,
): Promise<BridgeOutPriced> {
  const { proverTip } = args
  if (!acrossOutRoute(args.token, args.chainId))
    throw new WalletError("invariant", "Across has no route there")
  const rail = await requireBridgeOutRail(chain, tuple)
  const withdrawalFee = rail.fee
  const withdrawalRelayerTip = 0n
  if (args.token === "ETH") return quoteBridgeOutToEth({ config }, rail, args)
  const quoted: Promise<BridgeOutQuote> = price(
    l1PublicClient(config),
    { chainId: BigInt(config.l1ChainId) },
    rail.deployment,
    { ...args, token: args.token, fee: withdrawalFee, acrossApiUrl: acrossApiUrl(config) },
  )
  const quote = await quoted.catch((e: unknown) => {
    const cost = belowFloorCost(e)
    if (cost === undefined)
      throw new WalletError("bridge.quoteFailed", "bridge-out quote", { cause: e })
    const floor = bridgeFloor({ withdrawalFee, withdrawalRelayerTip, proverTip }, cost).toString()
    throw new WalletError("withdraw.bridgeBelowFloor", `below ${floor}`, {
      cause: e,
      data: { floor },
    })
  })
  return { ...quote, withdrawalFee, withdrawalRelayerTip, proverTip }
}

/**
 * A route from DAI to ETH on `chainId`: the PSM and Uniswap swap the DAI to WETH, and Across lands
 * it as ETH. A burn under Across's least, or one its fees leave nothing of, refuses as too small,
 * naming the least burn that clears.
 */
async function quoteBridgeOutToEth(
  { config }: Pick<BridgeOutFacts, "config">,
  rail: ExecutorRail,
  args: BridgeOutAsk,
): Promise<BridgeOutPriced> {
  const { proverTip } = args
  const withdrawalFee = rail.fee
  const withdrawalRelayerTip = 0n
  const funding = { withdrawalFee, withdrawalRelayerTip, proverTip }
  const below = (floor: bigint, cause?: unknown) =>
    new WalletError("withdraw.bridgeBelowFloor", `below ${floor}`, {
      ...(cause !== undefined && { cause }),
      data: { floor: floor.toString() },
    })
  const quote = await quoteExecutorAcrossOut(
    l1PublicClient(config),
    { chainId: BigInt(config.l1ChainId) },
    rail.deployment,
    {
      source: "DAI",
      token: "ETH",
      chainId: args.chainId,
      amount: args.amount,
      proverTip,
      fee: withdrawalFee,
      acrossApiUrl: acrossApiUrl(config),
    },
  ).catch((e: unknown) => {
    const least = e instanceof WalletError ? e.data?.least : undefined
    if (typeof least === "string") throw below(BigInt(least), e)
    if (e instanceof WalletError) throw e
    throw new WalletError("bridge.quoteFailed", "bridge-out quote", { cause: e })
  })
  if (quote.minReceived === undefined || quote.usdcMinOut === undefined) {
    throw below(bridgeFloor(funding, quote.tip.relayerTip + quote.acrossFeeSource) + 1n)
  }
  return {
    acrossFee: quote.acrossFee,
    minReceived: quote.minReceived,
    tip: quote.tip,
    ...funding,
    toEth: {
      acrossFeeSource: quote.acrossFeeSource,
      usdcMinOut: quote.usdcMinOut,
      conversionMinOut: quote.conversionMinOut,
    },
  }
}

/** Across's fee in DAI: at the quote's rate for ETH, else its USDC or USDT taken at par. */
export const acrossFeeInDai = (quote: Pick<BridgeOutPriced, "acrossFee" | "toEth">): bigint =>
  quote.toEth?.acrossFeeSource ?? quote.acrossFee * ACROSS_INPUT_TO_DAI

/**
 * The least burn an answer names: a refusal's floor, else the quote's own release tip and Across
 * fee, near the floor's as both are mostly gas.
 */
export const answerFloor = (answer: BridgeOutAnswer): bigint =>
  answer.below
    ? answer.floor
    : bridgeFloor(answer.quote, answer.quote.tip.relayerTip + acrossFeeInDai(answer.quote))

/** How far a send's fresh quote may land below the review's before the review shows it. */
export const BRIDGE_OUT_REPRICE_PERCENT = 1n

/**
 * The quote a send burns: `fresh`, read at the send, unless it refuses or lands less than
 * `reviewed` beyond {@link BRIDGE_OUT_REPRICE_PERCENT}.
 */
export const bridgeOutSendable = (
  reviewed: Pick<BridgeOutQuote, "minReceived">,
  fresh: BridgeOutAnswer,
): BridgeOutPriced | undefined =>
  fresh.quote &&
  fresh.quote.minReceived * 100n >= reviewed.minReceived * (100n - BRIDGE_OUT_REPRICE_PERCENT)
    ? fresh.quote
    : undefined

/** A bridge-out provider as the web wallet prices and lists it. */
export type WebBridgeOut = BridgeOutProvider<BridgeOutChain, BridgeOutAsk, BridgeOutPriced>

/**
 * Across, from the deployment's executor: its routes and quotes on the deployment that holds each
 * token, and its report on a deposit, read from the destination chain over `client`.
 */
export function acrossBridgeOut(
  facts: BridgeOutFacts,
  deps: {
    tupleOf: (token: string) => Promise<OxideEnvTuple>
    client: (chainId: number) => Pick<PublicClient, "getTransactionReceipt">
    price?: typeof quoteExecutorBridgeOut
  },
): WebBridgeOut {
  const { config, chain } = facts
  return {
    id: "across",
    routes: async (token) => {
      const tuple = await deps.tupleOf(token)
      const rail = await bridgeOutRail(chain, tuple)
      return rail ? bridgeOutChains(config, tuple, { eth: railLandsEth(rail) }) : []
    },
    quote: async (ask) => quoteBridgeOut(facts, await deps.tupleOf(ask.l2Token), ask, deps.price),
    async status(executeTxHash) {
      const status = await fetchAcrossDepositStatus(executeTxHash, {
        baseUrl: acrossApiUrl(config),
      })
      if (status?.status === "filled" || status?.status === "refunded") return status
      return status && { status: "pending" }
    },
    fill: async (chainId, fillTxHash, recipient) => {
      // The chain's listed contracts hold its SpokePool, the one emitter of its fills.
      const pools = config.features.across?.chains.find((c) => c.chainId === chainId)?.contracts
      if (!pools) return undefined
      const reader = fillReader(deps.client(chainId), [acrossFills(pools as Address[])])
      return (await reader.fill(fillTxHash, recipient))?.value
    },
  }
}

/** The provider an ask or a record names; a page that does not configure it refuses. */
export function requireBridgeOut(
  bridgeOut: (provider: BridgeOutProviderId) => WebBridgeOut | null,
  provider: BridgeOutProviderId,
): WebBridgeOut {
  const built = bridgeOut(provider)
  if (!built) throw new WalletError("config.invalid", `No ${provider} bridge-out on this page`)
  return built
}

/**
 * The bridge-out quotes and routes, built once by the page: each ask priced by its provider, and
 * the routes of every provider the page configures. `quote` and `routes` stand in for a demo.
 */
export function bridgeOutQueries(
  query: QueryFactory,
  facts: BridgeOutFacts,
  deps: {
    bridgeOut: (provider: BridgeOutProviderId) => WebBridgeOut | null
    quote?: (facts: BridgeOutFacts, ask: BridgeOutAsk) => Promise<BridgeOutPriced>
    routes?: (token: string) => Promise<BridgeOutChain[]>
  },
) {
  const { bridgeOut } = deps
  const quote =
    deps.quote ??
    ((_: BridgeOutFacts, ask: BridgeOutAsk) => requireBridgeOut(bridgeOut, ask.provider).quote(ask))
  const routes =
    deps.routes ??
    (async (token: string) => {
      const providers = BRIDGE_OUT_PROVIDERS.flatMap((id) => bridgeOut(id) ?? [])
      return (await Promise.all(providers.map((p) => p.routes(token)))).flat()
    })
  return {
    /** Polled while shown; a refusal of too small an amount is an answer, not an error. */
    bridgeOutQuote: query<[BridgeOutAsk], BridgeOutAnswer>("bridgeOutQuote", {
      load: (ask) =>
        quote(facts, ask).then(
          (priced): BridgeOutAnswer => ({ quote: priced }),
          (e: unknown): BridgeOutAnswer => {
            if (isBridgeBelowFloor(e)) return { below: true, floor: BigInt(e.data.floor) }
            throw e
          },
        ),
      poll: SWAP_QUOTE_REFRESH_MS,
    }),
    /** The bridge-out routes of the deployment that holds `token`. */
    bridgeOutRoutes: query<[string], BridgeOutChain[]>("bridgeOutRoutes", { load: routes }),
  }
}
