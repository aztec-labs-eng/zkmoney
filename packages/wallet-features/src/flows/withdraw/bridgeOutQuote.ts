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
  acrossBridgeRoute,
  fetchAcrossDepositStatus,
  isBridgeOutToken,
  quoteExecutorBridgeOut,
  type BridgeOutProviderId,
  type BridgeOutQuote,
  type BridgeOutToken,
} from "@obsidion/sdk"
import type { Address, PublicClient } from "viem"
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
  tokens: { symbol: BridgeOutToken; label?: string; address: Address }[]
}

/** The bridge-out providers a page can build, in the order their routes list. */
export const BRIDGE_OUT_PROVIDERS: readonly BridgeOutProviderId[] = ["across"]

/** The executor's adapters a bridge-out's route calls. */
const BRIDGE_OUT_ADAPTERS = ["makerPsm", "curve", "across"] as const

/** The key of the one bridge whose token the route converts: DAI's. */
const BRIDGE_OUT_BRIDGE = "dai"

/**
 * The executor a burn from `tuple` bridges out through: its deployment's `MultiStepExecutor`, which
 * converts and deposits in its release and pays the fee jar, where it has the route's adapters and
 * the factory of the escrow that keeps the refund's owner private; undefined otherwise. An
 * executor's deployment without a fee jar, or without a fee for its token, refuses.
 */
export async function bridgeOutRail(
  chain: BridgeOutReads,
  tuple: OxideEnvTuple,
): Promise<ExecutorRail | undefined> {
  // The route converts DAI alone: another token sent through it would fail at the conversion.
  if (tuple.bridgeKey !== BRIDGE_OUT_BRIDGE) return undefined
  const rail = await executorRail(chain, tuple, BRIDGE_OUT_ADAPTERS)
  return rail?.deployment.executor.recoveryEscrowFactory ? rail : undefined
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
 * The Across destinations a burn from `tuple` can reach: only the tokens oxide's route table
 * delivers to that chain.
 */
export function bridgeOutChains(
  config: Pick<BridgeOutConfig, "features">,
  tuple: Pick<OxideEnvTuple, "l2Token">,
): BridgeOutChain[] {
  const bridge = config.features.across
  if (!bridge) return []
  return bridge.chains
    .map((chain) => ({
      provider: "across" as const,
      l2Token: tuple.l2Token,
      chain,
      tokens: (chain.out ?? []).flatMap((token) =>
        token.address !== undefined &&
        isBridgeOutToken(token.symbol) &&
        acrossBridgeRoute(token.symbol, chain.chainId)
          ? [
              {
                symbol: token.symbol,
                ...(token.label !== undefined && { label: token.label }),
                address: token.address as Address,
              },
            ]
          : [],
      ),
    }))
    .filter((route) => route.tokens.length > 0)
}

const acrossApiUrl = (config: Pick<BridgeOutConfig, "features">) => config.features.across?.apiUrl

/** A bridge-out refused as too small: `floor` is the least burn that clears its fee and the bridge's. */
export const isBridgeBelowFloor = (e: unknown): e is WalletError & { data: { floor: string } } =>
  e instanceof WalletError && e.code === "withdraw.bridgeBelowFloor" && !!e.data?.floor

/**
 * What a refusal of too small an amount names above the burn's fee, in DAI units: Across's own fee
 * or minimum in its USDC/USDT input. `@obsidion/app-client` throws these as plain `Error`s, so
 * their text is parsed; `bridgeFloor.test.ts` fails when that text drifts. Remove once it throws
 * typed floor errors.
 */
export function belowFloorCost(e: unknown): bigint | undefined {
  const message = e instanceof Error ? diagnosticText(e) : ""
  const across =
    /below the Across minDeposit \((\d+)\)/.exec(message)?.[1] ??
    /must be above acrossFee \((\d+)\)/.exec(message)?.[1] ??
    /Bridge amount \d+ is too low to cover bridge fees (\d+)/.exec(message)?.[1]
  return across === undefined ? undefined : BigInt(across) * ACROSS_INPUT_TO_DAI
}

/** Scales Across's input units to DAI's 18 decimals. */
export const ACROSS_INPUT_TO_DAI = 10n ** BigInt(18 - ACROSS_INPUT_DECIMALS)

/** The decimals of what Across lands: the token on that chain, 18 for USDC and USDT on BNB. */
export const bridgeOutDecimals = (token: BridgeOutToken, chainId: number): number =>
  acrossBridgeRoute(token, chainId)?.acrossOutputTokenDecimals ?? ACROSS_INPUT_DECIMALS

/** The least burn a bridge-out clears: the withdrawal's fee and a faster one's price, then what the bridge costs. */
export const bridgeFloor = (
  quote: { withdrawalFee: bigint; proverTip: bigint },
  bridgeCost: bigint,
): bigint => quote.withdrawalFee + quote.proverTip + bridgeCost

/**
 * A bridge-out to price: `amount` DAI of L2 `l2Token`'s deployment to `token` on `chainId` over
 * `provider`, with `proverTip` paid out of the burn for a faster withdrawal.
 */
export interface BridgeOutAsk {
  provider: BridgeOutProviderId
  l2Token: string
  chainId: number
  token: BridgeOutToken
  amount: bigint
  proverTip: bigint
}

/** A bridge-out's quote, with the withdrawal fee and the faster withdrawal's price it was priced on. */
export type BridgeOutPriced = BridgeOutQuote & {
  withdrawalFee: bigint
  proverTip: bigint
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
  if (!acrossBridgeRoute(args.token, args.chainId))
    throw new WalletError("invariant", "Across has no route there")
  const rail = await requireBridgeOutRail(chain, tuple)
  const withdrawalFee = rail.fee
  // The release pays the fee jar the faster withdrawal's price with the fee; the portal takes no tip.
  const quoted: Promise<BridgeOutQuote> = price(l1PublicClient(config), rail.deployment, {
    token: args.token,
    chainId: args.chainId,
    amount: args.amount,
    proverTip: 0n,
    fee: withdrawalFee + proverTip,
    acrossApiUrl: acrossApiUrl(config),
  })
  const quote = await quoted.catch((e: unknown) => {
    const cost = belowFloorCost(e)
    if (cost === undefined)
      throw new WalletError("bridge.quoteFailed", "bridge-out quote", { cause: e })
    const floor = bridgeFloor({ withdrawalFee, proverTip }, cost).toString()
    throw new WalletError("withdraw.bridgeBelowFloor", `below ${floor}`, {
      cause: e,
      data: { floor },
    })
  })
  return { ...quote, withdrawalFee, proverTip }
}

/** The least burn an answer names: a refusal's floor, else the quote's own fees and Across's. */
export const answerFloor = (answer: BridgeOutAnswer): bigint =>
  answer.below
    ? answer.floor
    : bridgeFloor(answer.quote, answer.quote.acrossFee * ACROSS_INPUT_TO_DAI)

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
      return (await bridgeOutRail(chain, tuple)) ? bridgeOutChains(config, tuple) : []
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
