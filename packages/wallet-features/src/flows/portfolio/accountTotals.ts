import { selectHomeMain, type BalanceView, type Feed } from "@obsidion/front-core/headless"

/**
 * How far a figure can be trusted. `unknown` shows a placeholder, `provisional` a shimmering number
 * that may still change, and `final` a solid number.
 */
export type FigureState = "unknown" | "provisional" | "final"

/** A figure and how far it can be trusted. `value` is undefined exactly when the state is unknown. */
export interface Figure {
  value: bigint | undefined
  state: FigureState
}

/** What a figure read from the account's balances can be trusted for: the boot sync and the reads. */
export type FigureSync = Pick<BalanceView, "syncing" | "readThisSession">

const UNKNOWN: Figure = { value: undefined, state: "unknown" }

/**
 * A figure read from the account's balances. A zero read while the boot sync runs means only that
 * nothing is found yet, so it stays unknown. Any other figure may still rise until a read from this
 * session lands after the sync, and is final from then.
 */
export function selectFigure(value: bigint | undefined, sync: FigureSync): Figure {
  if (value === undefined || (sync.syncing && value === 0n)) return UNKNOWN
  return { value, state: !sync.syncing && sync.readThisSession ? "final" : "provisional" }
}

/** The sum of `parts`: unknown while any part is, final once every part is. */
export function sumFigures(parts: readonly Figure[]): Figure {
  let value = 0n
  for (const part of parts) {
    if (part.value === undefined) return UNKNOWN
    value += part.value
  }
  return { value, state: parts.every((part) => part.state === "final") ? "final" : "provisional" }
}

export interface AccountTotals {
  /** Main as shown: what the upgrade will land while held, else the balance plus funds arriving. */
  main: Figure
  /** Savings as last read plus funds arriving, or what the upgrade will land while held. */
  savings: Figure
  /** The investing assets' worth as last read; unknown until every asset held is priced. */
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
    investAvailable = false,
    investValue,
  }: {
    arriving: Pick<Feed["arriving"], "main" | "savings">
    upgradesLoaded: boolean
    lock: { checked: boolean; held: boolean; main?: bigint; savings?: bigint }
    savingsAvailable: boolean
    /** Savings' worth from its estimate, unknown until every line is valued. */
    savingsValue: bigint | undefined
    /** The profile lists an investing asset. */
    investAvailable?: boolean
    /** The investing assets' worth, unknown until every asset held is priced. */
    investValue?: bigint | undefined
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
  const savings = !savingsAvailable
    ? UNKNOWN
    : savingsHeld
    ? selectFigure(lock.savings, heldSync)
    : selectFigure(savingsValue === undefined ? undefined : savingsValue + arriving.savings, view)
  const invest = investAvailable ? selectFigure(investValue, view) : UNKNOWN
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
