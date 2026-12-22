import {
  holdingCatalog,
  type DeploymentHoldings,
  type Holding,
  type HoldingCatalog,
  type SkyEscrowHolding,
} from "@obsidion/core/oxide"
import type { Address } from "viem"
import type { SkyHoldingRef } from "../../storageMigrations/savingsMoves"
import type { BalanceEntry } from "./balances"
import type { RecordSet } from "../store/persistentStore"

export type HoldingLine = Holding & {
  exitOnly: boolean
  holdingIds: readonly string[]
}

export const startsMoves = (holding: Holding): boolean =>
  holding.rail === "executor" || holding.executorView !== undefined

const tokenKey = (token: string) => token.toLowerCase()

export function heldShares(
  balances: RecordSet<BalanceEntry>,
  scope: string,
  token: string,
): bigint | undefined {
  return balances.records.find((e) => e.scope === scope && tokenKey(e.token) === tokenKey(token))
    ?.atomic
}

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

export function savingsHoldings(
  deployment: DeploymentHoldings,
  listed: readonly string[] | undefined,
): Holding[] {
  const all = [...holdingCatalog(deployment, listed).holdings, ...deployment.holdings]
  return all.filter(
    (h, i) => all.findIndex((o) => tokenKey(o.l2Token) === tokenKey(h.l2Token)) === i,
  )
}

export const savingsHolding = (
  deployment: DeploymentHoldings,
  listed: readonly string[] | undefined,
): Holding | undefined => savingsHoldings(deployment, listed)[0]

export function savingsHoldingRef(
  deployment: DeploymentHoldings,
  listed: readonly string[] | undefined,
): SkyHoldingRef | undefined {
  const sky = savingsHoldings(deployment, listed).find(
    (h): h is SkyEscrowHolding => h.rail === "skyEscrow",
  )
  if (!sky) return undefined
  return { id: sky.id, factory: sky.escrow.factory as Address }
}
