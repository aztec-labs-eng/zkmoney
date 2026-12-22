import { bridgeByPortal, featureBridge } from "./deployment.js"
import type { OxideBridge, OxideDeployment } from "./deployment.js"
import { SKY_PROJECT, SKY_ROLES, VAULT_PROJECT, VAULT_ROLES } from "./holdings.js"
import type { RejectedHolding, SavingsPortal } from "./holdings.js"

type Problem = Omit<RejectedHolding, "id">

export interface PriceSource {
  kind: "defillama"
  coin: string
}

const DEFILLAMA_COIN = /^ethereum:0x[0-9a-fA-F]{40}$/

export interface MarketSource {
  kind: "coinmarketcap"
  id: number
}

export interface InvestPortal {
  id: string
  portal: string
  price: { kind: string; coin?: unknown }
  market?: { kind: string; id?: unknown }
}

export interface SpotHolding {
  id: string
  kind: "spot"
  l2Token: string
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
  holdings: readonly SpotHolding[]
  rejected: readonly RejectedHolding[]
}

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
