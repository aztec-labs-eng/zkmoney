import { selectHomeMain, type BalanceView, type Feed } from "@obsidion/front-core/headless"
import { selectFigure, sumFigures, tokensSync, UNKNOWN, type Figure } from "../../balanceFigure"

export interface AccountTotals {
  main: Figure
  savings: Figure
  invest: Figure
  total: Figure
  held: boolean
  savingsHeld: boolean
}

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
    arriving: Pick<Feed["arriving"], "main" | "savings">
    upgradesLoaded: boolean
    lock: { checked: boolean; held: boolean; main?: bigint; savings?: bigint }
    savingsAvailable: boolean
    savingsValue: bigint | undefined
    savingsTokens: readonly string[]
    investAvailable?: boolean
    investValue?: bigint | undefined
    investTokens?: readonly string[]
  },
): AccountTotals {
  const home = selectHomeMain(view, {
    arriving: arriving.main,
    lock: { checked: lock.checked, held: lock.held, main: lock.held ? lock.main : undefined },
    upgradesLoaded,
  })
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
    ? selectFigure(investValue, tokensSync(view, investTokens))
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
