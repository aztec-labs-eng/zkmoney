import { selectHomeMain, type BalanceView, type Feed } from "@obsidion/front-core/headless"
import { selectFigure, sumFigures, tokensSync, UNKNOWN, type Figure } from "../../balanceFigure"

export interface AccountTotals {
  /** Main as shown: what the upgrade will land while held, else the balance plus funds arriving. */
  main: Figure
  /** Savings as last read plus funds arriving, or what the upgrade will land while held. */
  savings: Figure
  /**
   * The investing assets' worth as last read plus the dollars buys spent that have yet to land;
   * unknown until every asset held is priced.
   */
  invest: Figure
  /**
   * Main, Savings and Invest together. Savings counts where the deployment has it, and Invest
   * where the profile lists an asset.
   */
  total: Figure
  /** An upgrade holds the balances at what it will land. */
  held: boolean
  /** Savings is held at what the upgrade will land. */
  savingsHeld: boolean
}

/** The whole account's figures. Funds on their way count where they land, flat. */
export function selectAccountTotals(
  view: BalanceView,
  {
    arriving,
    upgradesLoaded,
    lock,
    savingsAvailable,
    savingsValue,
    savingsTokens,
    investAvailable = false,
    investValue,
    investTokens = [],
  }: {
    arriving: Pick<Feed["arriving"], "main" | "savings" | "invest">
    upgradesLoaded: boolean
    lock: { checked: boolean; held: boolean; main?: bigint; savings?: bigint }
    savingsAvailable: boolean
    /** Savings' worth from its estimate, unknown until every line is valued. */
    savingsValue: bigint | undefined
    /** Each Savings line's share token: Savings is read this session once each of them is. */
    savingsTokens: readonly string[]
    /** The profile lists an investing asset. */
    investAvailable?: boolean
    /** The investing assets' worth, unknown until every asset held is priced. */
    investValue?: bigint | undefined
    /** Each investing asset's token: Invest is read this session once each of them is. */
    investTokens?: readonly string[]
  },
): AccountTotals {
  const home = selectHomeMain(view, {
    arriving: arriving.main,
    lock: { checked: lock.checked, held: lock.held, main: lock.held ? lock.main : undefined },
    upgradesLoaded,
  })
  // What the upgrade will land is read already: only the boot sync can still move it.
  const heldSync = { syncing: view.syncing, readThisSession: true }
  const main = home.known ? selectFigure(home.shown, lock.held ? heldSync : view) : UNKNOWN
  const savingsHeld = lock.held && lock.savings !== undefined
  const savings = savingsHeld
    ? selectFigure(lock.savings, heldSync)
    : selectFigure(
        savingsValue === undefined ? undefined : savingsValue + arriving.savings,
        tokensSync(view, savingsTokens),
      )
  const invest = investAvailable
    ? selectInvestFigure(view, { investValue, arriving: arriving.invest, investTokens })
    : UNKNOWN
  return {
    main,
    savings,
    invest,
    total: sumFigures([
      main,
      ...(savingsAvailable ? [savings] : []),
      ...(investAvailable ? [invest] : []),
    ]),
    held: lock.held,
    savingsHeld,
  }
}

/**
 * Investments' figure, on Portfolio and on Investments alike: the assets' worth as last read plus
 * the dollars `arriving` that buys spent and have yet to land, unknown while an asset held is
 * unpriced.
 */
export const selectInvestFigure = (
  view: Pick<BalanceView, "syncing" | "readTokens">,
  {
    investValue,
    arriving,
    investTokens,
  }: { investValue: bigint | undefined; arriving: bigint; investTokens: readonly string[] },
): Figure =>
  selectFigure(
    investValue === undefined ? undefined : investValue + arriving,
    tokensSync(view, investTokens),
  )
