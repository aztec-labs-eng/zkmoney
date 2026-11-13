import {
  holdingCatalog,
  investCatalog,
  isSpot,
  type DeploymentHoldings,
  type Holding,
  type HoldingCatalog,
  type HoldingKind,
  type SkyEscrowHolding,
  type SpotHolding,
} from "@obsidion/core/oxide"
import type { Address } from "viem"
import type { SkyHoldingRef } from "../storageMigrations/savingsMoves"
import type { BalanceEntry } from "./balances"
import type { RecordSet } from "./persistentStore"

/** One line of the account's holdings: the holding its moves go through, for its L2 token. */
export type HoldingLine = Holding & {
  /** The profile does not list it: it takes moves out only. */
  exitOnly: boolean
  /** Every deployment holding on the line's token: the moves of each changed its shares. */
  holdingIds: readonly string[]
}

export { isSpot }

const tokenKey = (token: string) => token.toLowerCase()

const onePerToken = <H extends Holding>(holdings: readonly H[]): H[] =>
  holdings.filter(
    (h, i) => holdings.findIndex((o) => tokenKey(o.l2Token) === tokenKey(h.l2Token)) === i,
  )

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
 * The holdings of `kind` the account sees, one line per L2 token: the catalog's in profile order,
 * then, in manifest order, every other deployment holding `scope` holds shares of, as exit-only, so
 * funds the profile stops listing can still leave.
 */
export function selectHoldings(
  catalog: HoldingCatalog,
  deployment: DeploymentHoldings,
  balances: RecordSet<BalanceEntry>,
  scope: string,
  kind: HoldingKind = "yield",
): HoldingLine[] {
  const idsOn = (token: string) =>
    deployment.holdings.filter((h) => tokenKey(h.l2Token) === token).map((h) => h.id)
  const lines = new Map<string, HoldingLine>()
  const add = (holding: Holding, exitOnly: boolean) => {
    const token = tokenKey(holding.l2Token)
    lines.set(token, { ...holding, exitOnly, holdingIds: idsOn(token) })
  }
  for (const holding of catalog.holdings) if (holding.kind === kind) add(holding, false)
  for (const holding of deployment.holdings) {
    if (holding.kind !== kind || lines.has(tokenKey(holding.l2Token))) continue
    if ((heldShares(balances, scope, holding.l2Token) ?? 0n) > 0n) add(holding, true)
  }
  return [...lines.values()]
}

/** Every deployment holding's L2 token, once, of any kind or listing: for readers of all funds. */
export const heldTokens = (deployment: DeploymentHoldings): string[] =>
  onePerToken(deployment.holdings).map((h) => h.l2Token)

/** The yield holdings Savings prices, one per share token: the listed ones, then the deployment's. */
export const savingsHoldings = (
  deployment: DeploymentHoldings,
  listed: readonly string[] | undefined,
): Holding[] =>
  onePerToken(
    [...holdingCatalog(deployment, listed).holdings, ...deployment.holdings].filter(
      (h) => h.kind === "yield",
    ),
  )

/** The spot holdings Invest prices, one per token: the listed ones, then the deployment's. */
export const investHoldings = (
  deployment: DeploymentHoldings,
  listed: readonly string[] | undefined,
): SpotHolding[] =>
  onePerToken(
    [...investCatalog(deployment, listed).holdings, ...deployment.holdings].filter(isSpot),
  )

/** The spot holding a deposit on each L1 token lands in, by the token in lowercase. */
export function investTokens(
  deployment: DeploymentHoldings,
  listed: readonly string[] | undefined,
): ReadonlyMap<string, string> {
  const tokens = new Map<string, string>()
  for (const holding of investHoldings(deployment, listed)) {
    const token = tokenKey(holding.held.underlying)
    if (!tokens.has(token)) tokens.set(token, holding.id)
  }
  return tokens
}

/** Every spot holding's id, listed or not. */
export const spotHoldings = (deployment: DeploymentHoldings): ReadonlySet<string> =>
  new Set(deployment.holdings.filter(isSpot).map((h) => h.id))

/** The first holding Savings prices, for a reader that takes one. */
export const savingsHolding = (
  deployment: DeploymentHoldings,
  listed: readonly string[] | undefined,
): Holding | undefined => savingsHoldings(deployment, listed)[0]

const SWAPS_INTO: Readonly<Record<HoldingKind, readonly HoldingKind[]>> = {
  yield: ["yield", "spot"],
  spot: ["spot", "yield"],
}

/** Whether the wallet offers a swap from `from` into `to`, by their kinds. */
export const swapPairAllowed = (from: Holding, to: Holding): boolean =>
  SWAPS_INTO[from.kind].includes(to.kind)

/**
 * The holding an older build's Savings moves count in. Those moves ran through a Sky escrow, so it
 * is the first holding on that rail, whose factory their replay reads.
 */
export function savingsHoldingRef(
  deployment: DeploymentHoldings,
  listed: readonly string[] | undefined,
): SkyHoldingRef | undefined {
  const sky = savingsHoldings(deployment, listed).find(
    (h): h is SkyEscrowHolding => h.rail === "skyEscrow",
  )
  if (!sky) return undefined
  const blocks = [sky.base, sky.held].map((bridge) => BigInt(bridge.tuple.deployedAtBlock ?? 0))
  const fromBlock = blocks.reduce((first, block) => (block < first ? block : first))
  return { id: sky.id, factory: sky.escrow.factory as Address, fromBlock }
}
