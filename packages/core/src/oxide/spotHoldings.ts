// A spot holding is an asset a person holds for its price: a private balance on its own bridge,
// deposited from L1 and withdrawn to it. No manifest feature names one. The profile's invest
// portals say which exist, each read from the pinned deployment's bridges, and its `invest` says
// which the wallet shows. An entry with a `base` and a `conversion` is traded too: bought from
// its base's token and sold back to it through the deployment's `MultiStepExecutor`.

import { isWellFormedNonZeroL1Address } from "./address.js"
import { bridgeByPortal, featureBridge } from "./deployment.js"
import type { OxideBridge, OxideDeployment } from "./deployment.js"
import {
  SKY_PROJECT,
  SKY_ROLES,
  VAULT_PROJECT,
  VAULT_ROLES,
  deploymentMultiStepExecutor,
} from "./holdings.js"
import type { MultiStepExecutor, RejectedHolding, SavingsPortal } from "./holdings.js"

type Problem = Omit<RejectedHolding, "id">

/**
 * Where a spot holding's dollar price is read. `defillama`: DefiLlama's price of `coin`, its id
 * of an Ethereum token as `ethereum:<address>`. The profile names the coin, so a test chain's
 * asset is priced as the mainnet token it stands for.
 */
export interface PriceSource {
  kind: "defillama"
  coin: string
}

const DEFILLAMA_COIN = /^ethereum:0x[0-9a-fA-F]{40}$/

/**
 * Where an asset's market figures are read: its market cap, volume and supply. `coinmarketcap`:
 * CoinMarketCap's numeric `id` of the asset, so a wrapped token can name the coin it stands for.
 */
export interface MarketSource {
  kind: "coinmarketcap"
  id: number
}

/** How a trade turns the base's token into the asset and back. */
export const SPOT_CONVERSION_KINDS = ["UniswapV3"] as const
export type SpotConversionKind = (typeof SPOT_CONVERSION_KINDS)[number]

/** The executor adapters a trade of each conversion runs through. */
export const SPOT_CONVERSION_ADAPTERS: Readonly<Record<SpotConversionKind, readonly string[]>> = {
  UniswapV3: ["makerPsm", "uniswapV3", "portalDeposit"],
}

/** The bridge key of wrapped ether: the one asset a sale's relayer tip has a price for. */
export const WRAPPED_ETHER_KEY = "weth"

/** What a trade's floor sits below its quote by, when the profile names none: 1%. */
export const DEFAULT_MAX_SLIPPAGE_BPS = 100
const MAX_SLIPPAGE_BPS = 1000

/** One pool of a swap path: its fee, in hundredths of a basis point, and the token it pays. */
export interface SwapHop {
  fee: number
  token: string
}

/**
 * How an asset is bought and sold: a burn of `base`'s token, or of the asset's, pays `executor`,
 * whose route swaps it and deposits the other into its portal. `UniswapV3`: `path` leads from the
 * asset's token to the stablecoin Maker's PSM trades for the base's token.
 */
export interface SpotTrade {
  /** The bridge a buy burns from and a sale lands on. */
  base: OxideBridge
  executor: MultiStepExecutor
  conversion: SpotConversionKind
  path: readonly SwapHop[]
  /** How far below its quote a trade's floor sits, in basis points. */
  maxSlippageBps: number
}

/** An investing asset the profile names: `portal`'s token, priced in dollars by `price`. */
export interface InvestPortal {
  /** The asset's id: what the profile's `invest` lists. */
  id: string
  portal: string
  /** A {@link PriceSource}; an unknown kind or a malformed coin rejects the holding alone. */
  price: { kind: string; coin?: unknown }
  /** A {@link MarketSource}; an unknown kind or a malformed id drops the market figures alone. */
  market?: { kind: string; id?: unknown }
  /** With `conversion`, the portal the asset is bought from; a malformed trade rejects the holding. */
  base?: string
  /** A {@link SpotConversionKind}; another value is rejected as unsupported. */
  conversion?: string
  /** One to four hops, each a fee tier and a token; another shape rejects the holding. */
  path?: unknown
  maxSlippageBps?: unknown
}

export interface SpotHolding {
  /** The profile's id for the asset. */
  id: string
  /** `spot`: its value is the asset's dollar price times the balance. */
  kind: "spot"
  /** The held bridge's L2 token: the token the holding's balance is in. */
  l2Token: string
  /** The asset's bridge: deposits arrive through it and withdrawals leave through it. */
  held: OxideBridge
  price: PriceSource
  market?: MarketSource
  /** Absent on an asset that is only deposited and withdrawn. */
  trade?: SpotTrade
}

function priceSource({ kind, coin }: InvestPortal["price"]): PriceSource | Problem {
  if (kind !== "defillama") return { code: "holding.unsupported", detail: `price ${kind}` }
  if (typeof coin !== "string" || !DEFILLAMA_COIN.test(coin)) {
    return { code: "holding.unsupported", detail: `price coin ${String(coin)}` }
  }
  return { kind, coin }
}

function marketSource(market: InvestPortal["market"]): MarketSource | undefined {
  if (market?.kind !== "coinmarketcap") return undefined
  const { id } = market
  return Number.isSafeInteger(id) && (id as number) > 0
    ? { kind: "coinmarketcap", id: id as number }
    : undefined
}

/** The most hops a path holds, and the largest fee tier a hop's `uint24` carries. */
const MAX_PATH_HOPS = 4
const MAX_HOP_FEE = 0xffffff

const isHop = (hop: unknown): hop is SwapHop => {
  if (typeof hop !== "object" || hop === null) return false
  const { fee, token } = hop as { fee?: unknown; token?: unknown }
  return (
    Number.isSafeInteger(fee) &&
    (fee as number) > 0 &&
    (fee as number) <= MAX_HOP_FEE &&
    typeof token === "string" &&
    isWellFormedNonZeroL1Address(token)
  )
}

const isPath = (path: unknown): path is readonly SwapHop[] =>
  Array.isArray(path) && path.length >= 1 && path.length <= MAX_PATH_HOPS && path.every(isHop)

/**
 * The trade the profile's `InvestPortal` names for `held`, on `deployment`; undefined when it names
 * none.
 */
function spotTrade(
  deployment: OxideDeployment,
  held: OxideBridge,
  { base, conversion, path, maxSlippageBps = DEFAULT_MAX_SLIPPAGE_BPS }: InvestPortal,
): SpotTrade | Problem | undefined {
  if (base === undefined && conversion === undefined) return undefined
  if (!(SPOT_CONVERSION_KINDS as readonly unknown[]).includes(conversion)) {
    return { code: "holding.unsupported", detail: `conversion ${String(conversion)}` }
  }
  const kind = conversion as SpotConversionKind
  if (held.key !== WRAPPED_ETHER_KEY) {
    return { code: "holding.unsupported", detail: `asset ${held.key}` }
  }
  const from = base === undefined ? undefined : bridgeByPortal(deployment, base)
  if (!from || from === held) return { code: "holding.unknownBridge", detail: `base ${base}` }
  if (!isPath(path)) {
    return { code: "holding.unsupported", detail: "path" }
  }
  const slippage = Number.isSafeInteger(maxSlippageBps) ? (maxSlippageBps as number) : 0
  if (slippage < 1 || slippage > MAX_SLIPPAGE_BPS) {
    return { code: "holding.unsupported", detail: `maxSlippageBps ${String(maxSlippageBps)}` }
  }
  const executor = deploymentMultiStepExecutor(deployment.features ?? [])
  if (!executor) return { code: "holding.noExecutor", detail: kind }
  const missing = SPOT_CONVERSION_ADAPTERS[kind].find((a) => executor.adapters[a] === undefined)
  if (missing !== undefined) {
    return { code: "holding.unusableAddress", detail: `${executor.id} ${missing}Adapter` }
  }
  return {
    base: from,
    executor,
    conversion: kind,
    path: path.map(({ fee, token }) => ({ fee, token })),
    maxSlippageBps: slippage,
  }
}

export interface DeploymentSpotHoldings {
  /** Profile order. */
  holdings: readonly SpotHolding[]
  rejected: readonly RejectedHolding[]
}

/** The L2 token of each Sky or vault feature and each savings portal, usable or not. */
function savingsTokens(
  deployment: OxideDeployment,
  savings: readonly SavingsPortal[],
): Set<string> {
  const roles: Readonly<Record<string, string>> = {
    [SKY_PROJECT]: SKY_ROLES.held,
    [VAULT_PROJECT]: VAULT_ROLES.held,
  }
  const featured = (deployment.features ?? []).map((feature) => {
    const role = roles[feature.project]
    return role === undefined ? undefined : featureBridge(deployment, feature, role)
  })
  const named = savings.map(({ portal }) => bridgeByPortal(deployment, portal))
  return new Set([...featured, ...named].flatMap((held) => held?.l2Token.toLowerCase() ?? []))
}

/**
 * Every spot holding `deployment` carries: one per asset of `invest`, the profile's invest
 * portals. An entry whose portal the deployment lacks adds none. An entry is rejected when the
 * wallet reads no price of its kind or its coin is malformed, when its id is a feature's, one of
 * `savings`' or an earlier entry's, or when its token is a Savings holding's or an earlier spot
 * holding's, or when it names a trade the deployment cannot run: an asset other than wrapped ether,
 * whose sale has no tip price, an unknown conversion, a base
 * that is no other bridge of it, a malformed path or slippage, or an executor without the
 * conversion's adapters. A rejected entry never hides one of another id.
 */
export function deploymentSpotHoldings(
  deployment: OxideDeployment,
  invest: readonly InvestPortal[] = [],
  savings: readonly SavingsPortal[] = [],
): DeploymentSpotHoldings {
  const ids = new Set([...(deployment.features ?? []), ...savings].map(({ id }) => id))
  const held = savingsTokens(deployment, savings)
  const holdings: SpotHolding[] = []
  const rejected: RejectedHolding[] = []
  for (const entry of invest) {
    const { id, portal, price, market } = entry
    const bridge = bridgeByPortal(deployment, portal)
    if (!bridge) continue
    const taken = ids.has(id)
    ids.add(id)
    const token = bridge.l2Token.toLowerCase()
    const read: PriceSource | Problem = taken
      ? { code: "holding.unsupported", detail: id }
      : held.has(token)
      ? { code: "holding.unsupported", detail: `portal ${portal}` }
      : priceSource(price)
    const trade = "code" in read ? undefined : spotTrade(deployment, bridge, entry)
    if ("code" in read) {
      rejected.push({ id, ...read })
    } else if (trade && "code" in trade) {
      rejected.push({ id, ...trade })
    } else {
      held.add(token)
      const figures = marketSource(market)
      holdings.push({
        id,
        kind: "spot",
        l2Token: bridge.l2Token,
        held: bridge,
        price: read,
        ...(figures ? { market: figures } : {}),
        ...(trade ? { trade } : {}),
      })
    }
  }
  return { holdings, rejected }
}
