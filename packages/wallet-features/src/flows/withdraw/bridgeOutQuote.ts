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
  quoteExecutorBridgeOut,
  type BridgeOutProviderId,
  type BridgeOutQuote,
  type BridgeOutToken,
} from "@obsidion/sdk"
import type { Address, PublicClient } from "viem"
import { fillReader } from "../deposit/bridgeChains"

export interface BridgeOutTokenProfile {
  symbol: BridgeOutToken
  label?: string
  address: string
}

export interface BridgeOutChainProfile {
  chainId: number
  name: string
  etaMinutes: number
  out?: readonly BridgeOutTokenProfile[]
  contracts?: readonly string[]
}

export interface BridgeOutProfile {
  apiUrl: string
  chains: readonly BridgeOutChainProfile[]
}

export type BridgeOutConfig = Pick<PageChainConfig, "l1Chain" | "l1RpcUrl" | "l1ChainId"> & {
  features: { across?: BridgeOutProfile }
}

export type BridgeOutReads = MultiStepExecutorReads

export interface BridgeOutFacts {
  config: BridgeOutConfig
  chain: BridgeOutReads
}

export interface BridgeOutChain {
  provider: BridgeOutProviderId
  l2Token: string
  chain: BridgeOutChainProfile
  tokens: { symbol: BridgeOutToken; label?: string; address: Address }[]
}

export const BRIDGE_OUT_PROVIDERS: readonly BridgeOutProviderId[] = ["across"]

const BRIDGE_OUT_ADAPTERS = ["makerPsm", "curve", "across"] as const

const BRIDGE_OUT_BRIDGE = "dai"

export async function bridgeOutRail(
  chain: BridgeOutReads,
  tuple: OxideEnvTuple,
): Promise<ExecutorRail | undefined> {
  if (tuple.bridgeKey !== BRIDGE_OUT_BRIDGE) return undefined
  return executorRail(chain, tuple, BRIDGE_OUT_ADAPTERS)
}

export async function requireBridgeOutRail(
  chain: BridgeOutReads,
  tuple: OxideEnvTuple,
): Promise<ExecutorRail> {
  const rail = await bridgeOutRail(chain, tuple)
  if (!rail) throw new WalletError("config.invalid", "No Across bridge-out for this deployment")
  return rail
}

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

export const isBridgeBelowFloor = (e: unknown): e is WalletError & { data: { floor: string } } =>
  e instanceof WalletError && e.code === "withdraw.bridgeBelowFloor" && !!e.data?.floor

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

export const ACROSS_INPUT_TO_DAI = 10n ** BigInt(18 - ACROSS_INPUT_DECIMALS)

export const bridgeOutDecimals = (token: BridgeOutToken, chainId: number): number =>
  acrossBridgeRoute(token, chainId)?.acrossOutputTokenDecimals ?? ACROSS_INPUT_DECIMALS

export const bridgeFloor = (
  quote: { withdrawalFee: bigint; withdrawalRelayerTip: bigint; proverTip: bigint },
  bridgeCost: bigint,
): bigint => quote.withdrawalFee + quote.withdrawalRelayerTip + quote.proverTip + bridgeCost

export interface BridgeOutAsk {
  provider: BridgeOutProviderId
  l2Token: string
  chainId: number
  token: BridgeOutToken
  amount: bigint
  proverTip: bigint
}

export type BridgeOutPriced = BridgeOutQuote & {
  withdrawalFee: bigint
  withdrawalRelayerTip: bigint
  proverTip: bigint
}

export type BridgeOutAnswer =
  | { quote: BridgeOutPriced; below?: undefined }
  | { below: true; floor: bigint; quote?: undefined }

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
  const withdrawalRelayerTip = 0n
  const quoted: Promise<BridgeOutQuote> = price(
    l1PublicClient(config),
    { chainId: BigInt(config.l1ChainId) },
    rail.deployment,
    { ...args, fee: withdrawalFee, acrossApiUrl: acrossApiUrl(config) },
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

export const answerFloor = (answer: BridgeOutAnswer): bigint =>
  answer.below
    ? answer.floor
    : bridgeFloor(
        answer.quote,
        answer.quote.tip.relayerTip + answer.quote.acrossFee * ACROSS_INPUT_TO_DAI,
      )

export const BRIDGE_OUT_REPRICE_PERCENT = 1n

export const bridgeOutSendable = (
  reviewed: Pick<BridgeOutQuote, "minReceived">,
  fresh: BridgeOutAnswer,
): BridgeOutPriced | undefined =>
  fresh.quote &&
  fresh.quote.minReceived * 100n >= reviewed.minReceived * (100n - BRIDGE_OUT_REPRICE_PERCENT)
    ? fresh.quote
    : undefined

export type WebBridgeOut = BridgeOutProvider<BridgeOutChain, BridgeOutAsk, BridgeOutPriced>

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
      const pools = config.features.across?.chains.find((c) => c.chainId === chainId)?.contracts
      if (!pools) return undefined
      const reader = fillReader(deps.client(chainId), [acrossFills(pools as Address[])])
      return (await reader.fill(fillTxHash, recipient))?.value
    },
  }
}

export function requireBridgeOut(
  bridgeOut: (provider: BridgeOutProviderId) => WebBridgeOut | null,
  provider: BridgeOutProviderId,
): WebBridgeOut {
  const built = bridgeOut(provider)
  if (!built) throw new WalletError("config.invalid", `No ${provider} bridge-out on this page`)
  return built
}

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
    bridgeOutRoutes: query<[string], BridgeOutChain[]>("bridgeOutRoutes", { load: routes }),
  }
}
