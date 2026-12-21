import { investTotal, type Feed } from "@obsidion/front-core"
import { useStore } from "@obsidion/front-core/react"
import { useUpgradeLock } from "@obsidion/wallet-features/flows/migration/useUpgradeLock"
import { useSession } from "../../session/session"
import { useDemoMode } from "../../dev/demoFlag"
import { useSavingsEstimate } from "@obsidion/wallet-features/flows/savings/useSavingsEstimate"
import { useSavings } from "@obsidion/wallet-features/flows/savings/useSavings"
import { useInvest } from "@obsidion/wallet-features/flows/invest/useInvest"
import {
  selectAccountTotals,
  type AccountTotals,
} from "@obsidion/wallet-features/flows/portfolio/accountTotals"

export type { AccountTotals }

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
  const invest = useInvest(session)
  return selectAccountTotals(view, {
    // Investments' buys in flight, as Investments counts them.
    arriving: { ...feed.arriving, invest: invest.arriving },
    upgradesLoaded: feed.upgradesLoaded,
    lock: {
      checked: lock.checked,
      held: lock.state === "held",
      main: lock.state === "held" ? lock.main : undefined,
      savings: lock.state === "held" ? lock.savings : undefined,
    },
    savingsAvailable: savings.available,
    savingsValue: estimate.value,
    savingsTokens: savings.lines.map(({ line }) => line.l2Token),
    investAvailable: invest.available,
    investValue: investTotal(invest),
    investTokens: invest.lines.map(({ asset }) => asset.l2Token),
  })
}
