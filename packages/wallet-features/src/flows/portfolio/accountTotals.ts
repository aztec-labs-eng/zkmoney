import { selectHomeMain, type BalanceView, type Feed } from "@obsidion/front-core/headless"

export interface AccountTotals {
  /** Main as shown: what the upgrade will land while held, else the balance plus funds arriving. */
  main: { shown: bigint | undefined; known: boolean; updating: boolean }
  /** Savings as last read plus funds arriving, or what the upgrade will land while held. */
  savings: bigint | undefined
  /**
   * The investing assets' worth as last read plus the dollars buys spent that have yet to land;
   * undefined until every asset held is priced.
   */
  invest: bigint | undefined
  /**
   * Main, Savings and Invest together, once each is known. Savings counts where the deployment has
   * it, and Invest where the profile lists an asset.
   */
  total: bigint | undefined
  /** An upgrade holds the balances at what it will land. */
  held: boolean
  /** Savings is held at what the upgrade will land. */
  savingsHeld: boolean
  /** Deposits are still being replayed, so either account's figure may still rise. */
  syncing: boolean
  /** Main, and so the total, may still change: deposits syncing or Main updating. */
  busy: boolean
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
    arriving: Pick<Feed["arriving"], "main" | "savings" | "invest">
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
  const main = selectHomeMain(view, {
    arriving: arriving.main,
    lock: { checked: lock.checked, held: lock.held, main: lock.held ? lock.main : undefined },
    upgradesLoaded,
  })
  const savingsHeld = lock.held && lock.savings !== undefined
  const savings = savingsHeld
    ? lock.savings
    : savingsValue === undefined
    ? undefined
    : savingsValue + arriving.savings
  const mainKnown = main.known && main.shown !== undefined
  const invest =
    investAvailable && investValue !== undefined ? investValue + arriving.invest : undefined
  const parts = [
    mainKnown ? main.shown : undefined,
    ...(savingsAvailable ? [savings] : []),
    ...(investAvailable ? [invest] : []),
  ]
  const total = parts.reduce<bigint | undefined>(
    (sum, part) => (sum === undefined || part === undefined ? undefined : sum + part),
    0n,
  )
  return {
    main,
    savings,
    invest,
    total,
    held: lock.held,
    savingsHeld,
    syncing: view.syncing,
    busy: view.syncing || main.updating,
  }
}
