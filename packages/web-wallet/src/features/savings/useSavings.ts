import {
  useAfter,
  useResource,
  useStore,
  type After,
  type SavingsHolding,
  type SavingsSource,
} from "@obsidion/front-core"
import { useSession } from "../../session/session"

/** The Savings surfaces show after the first balance. */
const SHOWN_AFTER: After = { firstBalance: true }

/**
 * The session's Savings for a view: null without a sUSDS deployment, and before the first balance;
 * the shares held at the vault's price.
 */
export function useSavings(): SavingsHolding & { source: SavingsSource | null } {
  const { milestones, savings, savingsHolding } = useSession()
  const shown = useAfter(milestones, SHOWN_AFTER)
  const built = useResource(savings)
  return { source: (shown && built) || null, ...useStore(savingsHolding) }
}
