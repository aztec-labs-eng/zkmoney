import { bridgeByPortal, type OxideDeployment } from "./deployment.js"
import { deploymentHoldings, type InvestPortal, type SavingsPortal } from "./holdings.js"

/** What a config profile version says of its pinned deployment's portals and holdings. */
export interface ProfileHoldings {
  portals?: {
    main: readonly string[]
    savings: readonly SavingsPortal[]
    invest?: readonly InvestPortal[]
  }
  holdings?: readonly string[]
  invest?: readonly string[]
  investCopy?: Readonly<Record<string, { terms?: readonly unknown[] }>>
}

/**
 * Why `deployment` cannot carry a profile's `portals`, `holdings` and `invest`; empty when it can.
 * Each portal must be a bridge of it, and each holding or asset the profile names or lists one it
 * holds. On mainnet a listed asset needs a terms link in `investCopy`. The wallet drops a portal
 * its deployment lacks, so this refuses the profile before it is published.
 */
export function profileHoldingsProblems(
  deployment: OxideDeployment,
  { portals, holdings, invest, investCopy }: ProfileHoldings,
  { mainnet = false }: { mainnet?: boolean } = {},
): string[] {
  const problems: string[] = []
  const faulted = new Set<string>()
  const bridge = (what: string, portal: string, id?: string) => {
    if (bridgeByPortal(deployment, portal)) return
    problems.push(`${what} ${portal} is no bridge of ${deployment.label}`)
    if (id !== undefined) faulted.add(id)
  }
  for (const portal of portals?.main ?? []) bridge("portals.main", portal)
  for (const { id, portal, base } of portals?.savings ?? []) {
    bridge(`savings portal ${id}'s portal`, portal, id)
    bridge(`savings portal ${id}'s base`, base, id)
  }
  const assets = portals?.invest ?? []
  for (const { id, portal, base } of assets) {
    bridge(`invest portal ${id}'s portal`, portal, id)
    bridge(`invest portal ${id}'s base`, base, id)
  }
  const portalIds = new Set(assets.map(({ id }) => id))
  for (const id of invest ?? []) {
    if (portalIds.has(id)) continue
    problems.push(`invest lists ${id}, which portals.invest does not name`)
  }
  const named = new Set([...(portals?.savings ?? []).map(({ id }) => id), ...(holdings ?? [])])
  const read = deploymentHoldings(deployment, portals?.savings, assets)
  for (const { id, code, detail } of read.rejected) {
    if (!named.has(id) && !portalIds.has(id)) continue
    problems.push(`holding ${id} is refused: ${code} ${detail}`)
    faulted.add(id)
  }
  for (const id of named) {
    if (faulted.has(id) || read.holdings.some((holding) => holding.id === id)) continue
    problems.push(`holding ${id} is no holding of ${deployment.label}`)
  }
  if (mainnet) {
    for (const id of invest ?? []) {
      if (investCopy?.[id]?.terms?.length) continue
      problems.push(`asset ${id} is listed on mainnet with no terms link in investCopy`)
    }
  }
  return problems
}
