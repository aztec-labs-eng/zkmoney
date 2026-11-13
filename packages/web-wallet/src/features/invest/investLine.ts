import { investCatalog, isSpot, type DeploymentHoldings } from "@obsidion/core/oxide"
import {
  balanceScope,
  derived,
  heldShares,
  holdingUsd,
  memoryStore,
  selectHoldings,
  type BalanceEntry,
  type HoldingLine,
  type QueryState,
  type ReadonlyStore,
  type RecordSet,
  type Service,
} from "@obsidion/front-core"
import type { ObsidionAccount } from "@obsidion/sdk"
import type { Session } from "../../session/session"
import type { SavingsPrice, SavingsPriceRead } from "../../session/pageChain"

/** One asset's line: the units held, valued at the asset's dollar price. */
export interface InvestLineFigures {
  line: HoldingLine
  /** Undefined until read, and when its read failed with none kept. */
  price?: SavingsPrice
  /** The units held, in the asset's base units; undefined until the balance store reads them. */
  units?: bigint
  /** What the units are worth at `DEFAULT_DECIMALS`; undefined until units and price are read. */
  usd?: bigint
}

/** The account's Invest: every asset it can buy or holds. */
export interface InvestLine {
  /** The profile's assets in its order, then each unlisted one the account holds, exit-only. */
  lines: readonly InvestLineFigures[]
  /**
   * The holdings and every asset's units are read, listed or not, and the prices have answered: no
   * lines is none.
   */
  hydrated: boolean
}

/** A visitor's: it holds no assets. */
export const NO_INVEST: ReadonlyStore<InvestLine> = memoryStore<InvestLine>({
  lines: [],
  hydrated: false,
}).readonly

const ready = <T>(state: QueryState<T>) => (state.status === "ready" ? state.value : undefined)

/** The account's Invest lines and their figures, from what is already read. */
export function selectInvestLine(
  listed: readonly string[] | undefined,
  holdings: QueryState<DeploymentHoldings>,
  prices: QueryState<readonly SavingsPriceRead[]>,
  balances: RecordSet<BalanceEntry>,
  scope: string | undefined,
): InvestLine {
  const deployment = ready(holdings)
  if (!deployment || scope === undefined) return { lines: [], hydrated: false }
  const catalog = investCatalog(deployment, listed)
  const lines = selectHoldings(catalog, deployment, balances, scope, "spot").map((line) => {
    const token = line.l2Token.toLowerCase()
    const read = ready(prices)?.find((p) => p.holding.l2Token.toLowerCase() === token)
    const price = read && !("failed" in read) ? read : undefined
    const units = heldShares(balances, scope, line.l2Token)
    return {
      line,
      ...(price ? { price } : {}),
      ...(units === undefined ? {} : { units }),
      ...(units !== undefined && price ? { usd: holdingUsd(units, price) } : {}),
    }
  })
  return {
    lines,
    hydrated:
      prices.status !== "pending" &&
      deployment.holdings
        .filter(isSpot)
        .every((h) => heldShares(balances, scope, h.l2Token) !== undefined),
  }
}

/** The session's Invest, rebuilt as its holdings, prices and balances change. */
export function investLine(
  page: Session["page"],
  account: Service<ObsidionAccount>,
  balances: { view: ReadonlyStore<RecordSet<BalanceEntry>> },
): ReadonlyStore<InvestLine> {
  return derived(
    [page.chain.holdings, page.chain.investPrices, balances.view, account] as const,
    (holdings, prices, balances, owner) =>
      selectInvestLine(
        page.config.invest,
        holdings,
        prices,
        balances,
        owner.status === "ready"
          ? balanceScope(page.config.network, owner.value.getCompleteAddress().toString())
          : undefined,
      ),
  )
}
