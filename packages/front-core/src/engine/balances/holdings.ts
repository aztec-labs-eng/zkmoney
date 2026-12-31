import {
  holdingCatalog,
  type DeploymentHoldings,
  type Holding,
  type HoldingCatalog,
} from "@obsidion/core/oxide"
import type { BalanceEntry } from "./balances"
import type { RecordSet } from "../store/persistentStore"

/** One line of the account's holdings: the holding its moves go through, for its L2 token. */
export type HoldingLine = Holding & {
  /** The profile does not list it: it takes moves out only. */
  exitOnly: boolean
  /** Every deployment holding on the line's token: the moves of each changed its shares. */
  holdingIds: readonly string[]
}

const tokenKey = (token: string) => token.toLowerCase()

/** The shares `scope`'s balance reads hold of `token`; undefined until one is read. */
export function heldShares(
  balances: RecordSet<BalanceEntry>,
  scope: string,
  token: string,
): bigint | undefined {
  return balances.records.find((e) => e.scope === scope && tokenKey(e.token) === tokenKey(token))
    ?.atomic
}

/**
 * The holdings the account sees, one line per L2 token: the catalog's in profile order, then, in
 * manifest order, every other deployment holding `scope` holds shares of, as exit-only, so funds
 * the profile stops listing can still leave.
 */
export function selectHoldings(
  catalog: HoldingCatalog,
  deployment: DeploymentHoldings,
  balances: RecordSet<BalanceEntry>,
  scope: string,
): HoldingLine[] {
  const idsOn = (token: string) =>
    deployment.holdings.filter((h) => tokenKey(h.l2Token) === token).map((h) => h.id)
  const lines = new Map<string, HoldingLine>()
  const add = (holding: Holding, exitOnly: boolean) => {
    const token = tokenKey(holding.l2Token)
    lines.set(token, { ...holding, exitOnly, holdingIds: idsOn(token) })
  }
  for (const holding of catalog.holdings) add(holding, false)
  for (const holding of deployment.holdings) {
    if (lines.has(tokenKey(holding.l2Token))) continue
    if ((heldShares(balances, scope, holding.l2Token) ?? 0n) > 0n) add(holding, true)
  }
  return [...lines.values()]
}

/** The holdings Savings prices, one per share token: the listed ones, then the deployment's. */
export function savingsHoldings(
  deployment: DeploymentHoldings,
  listed: readonly string[] | undefined,
): Holding[] {
  const all = [...holdingCatalog(deployment, listed).holdings, ...deployment.holdings]
  return all.filter(
    (h, i) => all.findIndex((o) => tokenKey(o.l2Token) === tokenKey(h.l2Token)) === i,
  )
}

/** The first holding Savings prices, for a reader that takes one. */
export const savingsHolding = (
  deployment: DeploymentHoldings,
  listed: readonly string[] | undefined,
): Holding | undefined => savingsHoldings(deployment, listed)[0]

/** Whether a holding is Sky's savings: its shares convert from DAI through USDS. */
export const isSkyHolding = (holding: Pick<Holding, "conversion">): boolean =>
  holding.conversion === "DaiUsds"

/** The holding a retired rollup's Savings move counts in: every one of those saved with Sky. */
export const retiredMovesHolding = (
  deployment: DeploymentHoldings,
  listed: readonly string[] | undefined,
): Holding | undefined => savingsHoldings(deployment, listed).find(isSkyHolding)
