// A spot holding is an asset a person holds for its price: a private balance on its own bridge,
// deposited from L1 and withdrawn to it. No manifest feature names one. The profile's invest
// portals say which exist, each read from the pinned deployment's bridges, and its `invest` says
// which the wallet shows.

import { bridgeByPortal, featureBridge } from "./deployment.js"
import type { OxideBridge, OxideDeployment } from "./deployment.js"
import { SKY_PROJECT, SKY_ROLES, VAULT_PROJECT, VAULT_ROLES } from "./holdings.js"
import type { RejectedHolding, SavingsPortal } from "./holdings.js"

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

/** An investing asset the profile names: `portal`'s token, priced in dollars by `price`. */
export interface InvestPortal {
  /** The asset's id: what the profile's `invest` lists. */
  id: string
  portal: string
  /** A {@link PriceSource}; an unknown kind or a malformed coin rejects the holding alone. */
  price: { kind: string; coin?: unknown }
  /** A {@link MarketSource}; an unknown kind or a malformed id drops the market figures alone. */
  market?: { kind: string; id?: unknown }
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
 * holding's. A rejected entry never hides one of another id.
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
  for (const { id, portal, price, market } of invest) {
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
    if ("code" in read) {
      rejected.push({ id, ...read })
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
      })
    }
  }
  return { holdings, rejected }
}
