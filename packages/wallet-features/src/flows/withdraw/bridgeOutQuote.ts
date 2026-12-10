import { WITHDRAW_RELAYER_TIP, WITHDRAWAL_FEES } from "@obsidion/core/constants"
import { diagnosticText } from "@obsidion/core/errors"
import type { MultiStepExecutor } from "@obsidion/core/oxide"
import type { OxideEnvTuple } from "@obsidion/core/types"
import {
  ACROSS_INPUT_DECIMALS,
  acrossFills,
  l1PublicClient,
  requireTupleField,
  WalletError,
  type BridgeOutProvider,
  type ExecutorReads,
  type PageChainConfig,
  type QueryFactory,
  SWAP_QUOTE_REFRESH_MS,
  withdrawalExecutor,
} from "@obsidion/front-core/headless"
import {
  acrossBridgeRoute,
  fetchAcrossDepositStatus,
  quoteAcrossBridgeOnWithdraw,
  quoteExecutorBridgeOut,
  type ExecutorBridgeOutDeployment,
  type BridgeOutProviderId,
  type BridgeOutQuote,
  type BridgeOutToken,
} from "@obsidion/sdk"
import type { Address, PublicClient } from "viem"
import { fillReader } from "../deposit/bridgeChains"

/** A token a withdrawal can land on a bridge chain. */
export interface BridgeOutTokenProfile {
  symbol: BridgeOutToken
  label?: string
  address: string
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

/** The page's reads a bridge-out makes: the executors' terms and the escrow factory a burn pays. */
export interface BridgeOutReads extends ExecutorReads {
  /**
   * The Across escrow factory a burn from `tuple`'s deployment pays; undefined where the page has
   * no Across exit for it.
   */
  acrossEscrowFactory(tuple: OxideEnvTuple): Promise<string | undefined>
  /** The `MultiStepExecutor` a burn from `tuple` bridges out through; undefined where it has none. */
  multiStepExecutor(tuple: OxideEnvTuple): Promise<MultiStepExecutor | undefined>
}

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

/**
 * What a burn bridges out through: the deployment's `MultiStepExecutor`, which converts and
 * deposits in its release and pays `fee` to the fee jar, or an Across escrow from `factory`.
 */
export type BridgeOutRail =
  | { kind: "executor"; deployment: ExecutorBridgeOutDeployment; fee: bigint }
  | { kind: "escrow"; factory: Address }

/** The executor's adapters a bridge-out's route calls. */
const BRIDGE_OUT_ADAPTERS = ["makerPsm", "curve", "across"] as const

/**
 * The rail a burn from `tuple` bridges out through: its executor where it has one with the
 * route's adapters, else its escrow factory; undefined with neither. An executor's deployment
 * without a fee jar, or without a fee for its token, refuses.
 */
export async function bridgeOutRail(
  chain: Pick<BridgeOutReads, "acrossEscrowFactory" | "multiStepExecutor">,
  tuple: OxideEnvTuple,
): Promise<BridgeOutRail | undefined> {
  const executor = await chain.multiStepExecutor(tuple)
  if (executor && BRIDGE_OUT_ADAPTERS.every((kind) => executor.adapters[kind])) {
    const fee = tuple.bridgeKey === undefined ? undefined : WITHDRAWAL_FEES[tuple.bridgeKey]
    if (!tuple.feeJar || fee === undefined) {
      throw new WalletError("config.invalid", "No withdrawal fee jar or fee for this deployment")
    }
    return {
      kind: "executor",
      fee,
      deployment: {
        executor,
        portal: requireTupleField(tuple, "portal") as Address,
        dai: requireTupleField(tuple, "token") as Address,
        feeJar: tuple.feeJar as Address,
      },
    }
  }
  const factory = (await chain.acrossEscrowFactory(tuple)) as Address | undefined
  return factory && { kind: "escrow", factory }
}

/** {@link bridgeOutRail}, refusing a deployment with neither. */
export async function requireBridgeOutRail(
  chain: Pick<BridgeOutReads, "acrossEscrowFactory" | "multiStepExecutor">,
  tuple: OxideEnvTuple,
): Promise<BridgeOutRail> {
  const rail = await bridgeOutRail(chain, tuple)
  if (!rail) throw new WalletError("config.invalid", "No Across bridge-out for this deployment")
  return rail
}

/**
 * The Across destinations a burn from `tuple` can reach: none without a `rail` to bridge through,
 * and only the tokens oxide's route table delivers to that chain.
 */
export function bridgeOutChains(
  config: Pick<BridgeOutConfig, "features">,
  rail: BridgeOutRail | undefined,
  tuple: Pick<OxideEnvTuple, "l2Token">,
): BridgeOutChain[] {
  const bridge = config.features.across
  if (!bridge || !rail) return []
  return bridge.chains
    .map((chain) => ({
      provider: "across" as const,
      l2Token: tuple.l2Token,
      chain,
      tokens: (chain.out ?? [])
        .filter((token) => acrossBridgeRoute(token.symbol, chain.chainId))
        .map((token) => ({
          symbol: token.symbol,
          ...(token.label !== undefined && { label: token.label }),
          address: token.address as Address,
        })),
    }))
    .filter((route) => route.tokens.length > 0)
}

const acrossApiUrl = (config: Pick<BridgeOutConfig, "features">) => config.features.across?.apiUrl

/** Any address will do: the simulation only prices the relayer's run. */
const QUOTE_SENDER = `0x${"5e".repeat(20)}` as Address

/** A bridge-out refused as too small: `floor` is the least burn whose escrow pays its relayer. */
export const isBridgeBelowFloor = (e: unknown): e is WalletError & { data: { floor: string } } =>
  e instanceof WalletError && e.code === "withdraw.bridgeBelowFloor" && !!e.data?.floor

/**
 * What a refusal of too small an amount names, in DAI units: the escrow relayer's tip, or, before
 * that tip is priced, Across's own fee or minimum in its USDC/USDT input, which leaves the escrow
 * tip out of the floor. oxide-client throws these as plain `Error`s, so their text is parsed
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
export const bridgeOutDecimals = (token: BridgeOutToken, chainId: number): number =>
  acrossBridgeRoute(token, chainId)?.acrossOutputTokenDecimals ?? ACROSS_INPUT_DECIMALS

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
  token: BridgeOutToken
  amount: bigint
  proverTip: bigint
}

/**
 * A bridge-out's quote, with the withdrawal fee and tips it was priced on. On the executor rail
 * the burn pays no withdrawal relayer: `tip` is what the release pays.
 */
export type BridgeOutPriced = BridgeOutQuote & {
  withdrawalFee: bigint
  withdrawalRelayerTip: bigint
  proverTip: bigint
}

/** A priced bridge-out, or a refusal naming the least burn that clears. */
export type BridgeOutAnswer =
  | { quote: BridgeOutPriced; below?: undefined }
  | { below: true; floor: bigint; quote?: undefined }

/**
 * What a bridge-out of `amount` DAI costs and lands, priced on L1 and with Across, on the rail of
 * `tuple`, the deployment that holds the burned token.
 */
export async function quoteBridgeOut(
  { config, chain }: BridgeOutFacts,
  tuple: OxideEnvTuple,
  args: BridgeOutAsk,
  price = quoteAcrossBridgeOnWithdraw,
  priceOnExecutor = quoteExecutorBridgeOut,
): Promise<BridgeOutPriced> {
  const { proverTip } = args
  const route = acrossBridgeRoute(args.token, args.chainId)
  if (!route) throw new WalletError("invariant", "Across has no route there")
  const rail = await requireBridgeOutRail(chain, tuple)
  let withdrawalFee: bigint
  let withdrawalRelayerTip: bigint
  let quoted: Promise<BridgeOutQuote>
  if (rail.kind === "executor") {
    withdrawalFee = rail.fee
    withdrawalRelayerTip = 0n
    quoted = priceOnExecutor(
      l1PublicClient(config),
      { chainId: BigInt(config.l1ChainId) },
      rail.deployment,
      {
        ...args,
        fee: withdrawalFee,
        acrossApiUrl: acrossApiUrl(config),
      },
    )
  } else {
    const plain = await withdrawalExecutor(chain, tuple, "plain")
    withdrawalFee = plain.fee
    withdrawalRelayerTip = WITHDRAW_RELAYER_TIP
    quoted = price(
      l1PublicClient(config),
      {
        acrossBridgeEscrowFactory: rail.factory,
        operationExecutor: requireTupleField(tuple, "operationExecutor") as Address,
        dai: requireTupleField(tuple, "token") as Address,
      },
      {
        route,
        amount: args.amount,
        withdrawalFee,
        withdrawalRelayerTip,
        proverTip,
        escrowFunding: args.amount - withdrawalFee - withdrawalRelayerTip - proverTip,
        sender: QUOTE_SENDER,
        acrossApiUrl: acrossApiUrl(config),
      },
    )
  }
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
 * The least burn an answer names: a refusal's floor, else the quote's own escrow tip and Across
 * fee, near the floor's as both are mostly gas.
 */
export const answerFloor = (answer: BridgeOutAnswer): bigint =>
  answer.below
    ? answer.floor
    : bridgeFloor(
        answer.quote,
        answer.quote.tip.relayerTip + answer.quote.acrossFee * ACROSS_INPUT_TO_DAI,
      )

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
 * Across, from oxide's escrow: its routes and quotes on the deployment that holds each token, and
 * its report on a deposit, read from the destination chain over `client`.
 */
export function acrossBridgeOut(
  facts: BridgeOutFacts,
  deps: {
    tupleOf: (token: string) => Promise<OxideEnvTuple>
    client: (chainId: number) => Pick<PublicClient, "getTransactionReceipt">
    price?: typeof quoteAcrossBridgeOnWithdraw
    priceOnExecutor?: typeof quoteExecutorBridgeOut
  },
): WebBridgeOut {
  const { config, chain } = facts
  return {
    id: "across",
    routes: async (token) => {
      const tuple = await deps.tupleOf(token)
      return bridgeOutChains(config, await bridgeOutRail(chain, tuple), tuple)
    },
    quote: async (ask) =>
      quoteBridgeOut(facts, await deps.tupleOf(ask.l2Token), ask, deps.price, deps.priceOnExecutor),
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
