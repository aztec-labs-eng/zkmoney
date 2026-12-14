// A spot holding is an asset a person holds for its price: a private balance on its own bridge,
// deposited from L1 and withdrawn to it. No manifest feature names one. The profile's invest
// portals say which exist, each read from the pinned deployment's bridges, and its `invest` says
// which the wallet shows.

import { bridgeByPortal, featureBridge } from "./deployment.js"
import type { OxideBridge, OxideDeployment } from "./deployment.js"
import { SKY_PROJECT, SKY_ROLES, VAULT_PROJECT, VAULT_ROLES } from "./holdings.js"
import type { RejectedHolding, SavingsPortal } from "./holdings.js"

/** Where a spot holding's dollar price is read. `defillama`: by the held token's L1 address. */
export const PRICE_KINDS = ["defillama"] as const

export interface PriceSource {
  kind: (typeof PRICE_KINDS)[number]
}

/** An investing asset the profile names: `portal`'s token, priced in dollars by `price`. */
export interface InvestPortal {
  /** The asset's id: what the profile's `invest` lists. */
  id: string
  portal: string
  /** A {@link PriceSource}; an unknown kind rejects the holding, never the profile. */
  price: { kind: string }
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
}

const isPriceKind = (kind: string): kind is PriceSource["kind"] =>
  (PRICE_KINDS as readonly string[]).includes(kind)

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
 * wallet reads no price of its kind, when its id is a feature's, one of `savings`' or an earlier
 * entry's, or when its token is a Savings holding's. A rejected entry never hides another.
 */
export function deploymentSpotHoldings(
  deployment: OxideDeployment,
  invest: readonly InvestPortal[] = [],
  savings: readonly SavingsPortal[] = [],
): DeploymentSpotHoldings {
  const ids = new Set([...(deployment.features ?? []), ...savings].map(({ id }) => id))
  const saved = savingsTokens(deployment, savings)
  const holdings: SpotHolding[] = []
  const rejected: RejectedHolding[] = []
  const reject = (id: string, detail: string) =>
    rejected.push({ id, code: "holding.unsupported", detail })
  for (const { id, portal, price } of invest) {
    const held = bridgeByPortal(deployment, portal)
    if (!held) continue
    const taken = ids.has(id)
    ids.add(id)
    const { kind } = price
    if (taken) reject(id, id)
    else if (saved.has(held.l2Token.toLowerCase())) reject(id, `portal ${portal}`)
    else if (!isPriceKind(kind)) reject(id, `price ${kind}`)
    else holdings.push({ id, kind: "spot", l2Token: held.l2Token, held, price: { kind } })
  }
  return { holdings, rejected }
}

/**
 * The spot holdings the wallet lists, one per L2 token: those the profile's `listed` ids name, in
 * its order, the first listed keeping a token's line. A profile without a list shows none.
 */
export function investCatalog(
  deployment: DeploymentSpotHoldings,
  listed: readonly string[] | undefined,
): readonly SpotHolding[] {
  const lines = new Map<string, SpotHolding>()
  for (const id of listed ?? []) {
    const holding = deployment.holdings.find((h) => h.id === id)
    const token = holding?.l2Token.toLowerCase()
    if (holding && token !== undefined && !lines.has(token)) lines.set(token, holding)
  }
  return [...lines.values()]
}
