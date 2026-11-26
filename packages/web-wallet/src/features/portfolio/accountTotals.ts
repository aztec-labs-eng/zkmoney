import { selectHomeMain, type BalanceView, type Feed } from "@obsidion/front-core"
import { useStore } from "@obsidion/front-core/react"
import { useUpgradeLock } from "@obsidion/wallet-features/flows/migration/useUpgradeLock"
import { useSession } from "../../session/session"
import { useDemoMode } from "../../dev/demoFlag"
import { useSavingsEstimate } from "@obsidion/wallet-features/flows/savings/useSavingsEstimate"
import { useSavings } from "@obsidion/wallet-features/flows/savings/useSavings"

export interface AccountTotals {
  /** Main as shown: what the upgrade will land while held, else the balance plus funds arriving. */
  main: { shown: bigint | undefined; known: boolean; updating: boolean }
  /** Savings as last read plus funds arriving, or what the upgrade will land while held. */
  savings: bigint | undefined
  /** Main and Savings together, once both are known; Main alone without a Savings deployment. */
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
  }: {
    arriving: Pick<Feed["arriving"], "main" | "savings">
    upgradesLoaded: boolean
    lock: { checked: boolean; held: boolean; main?: bigint; savings?: bigint }
    savingsAvailable: boolean
    /** Savings' worth from its estimate, unknown until every line is valued. */
    savingsValue: bigint | undefined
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
  const total = !mainKnown
    ? undefined
    : !savingsAvailable
    ? main.shown
    : savings === undefined
    ? undefined
    : main.shown! + savings
  return {
    main,
    savings,
    total,
    held: lock.held,
    savingsHeld,
    syncing: view.syncing,
    busy: view.syncing || main.updating,
  }
}

/** {@link selectAccountTotals} over the session, with the feed the view already holds. */
export function useAccountTotals(feed: Pick<Feed, "arriving" | "upgradesLoaded">): AccountTotals {
  const session = useSession()
  const view = useStore(session.balances.view)
  const lock = useUpgradeLock(
    session,
    useStore(session.identity, (s) => s.value?.address),
    useDemoMode().active(),
  )
  const savings = useSavings(session)
  const estimate = useSavingsEstimate(session, savings, false)
  return selectAccountTotals(view, {
    arriving: feed.arriving,
    upgradesLoaded: feed.upgradesLoaded,
    lock: {
      checked: lock.checked,
      held: lock.state === "held",
      main: lock.state === "held" ? lock.main : undefined,
      savings: lock.state === "held" ? lock.savings : undefined,
    },
    savingsAvailable: savings.available,
    savingsValue: savings.hydrated && savings.lines.length === 0 ? 0n : estimate.value,
  })
}
