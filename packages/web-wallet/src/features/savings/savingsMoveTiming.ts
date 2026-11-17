/**
 * A move's time note in words, and the page's shared timing a view reads it from.
 */
import {
  memoryStore,
  type QueryState,
  type SavingsMoveEta,
  type SavingsMoveTiming,
  serviceStatus,
  useStore,
} from "@obsidion/front-core"
import { etaLabel } from "../withdraw/WithdrawalSpeedPicker"
import { useSession } from "../../session/session"

const UNREAD = memoryStore<QueryState<SavingsMoveTiming>>({ status: "pending" }).readonly

/** The shared timing once the wallet is up; undefined while it loads or where a read failed. */
export function useSavingsMoveTiming(): SavingsMoveTiming | undefined {
  const { page, wallet } = useSession()
  const up = useStore(wallet, serviceStatus) === "ready"
  const timing = useStore(up ? page.savingsMoveTiming() : UNREAD)
  return timing.status === "ready" ? timing.value : undefined
}

/** "about 25 min", to follow other words. */
export const etaPhrase = (seconds: number): string => etaLabel(seconds).replace(/^About/, "about")

/** "About 12 min left" while a leg counts down, "Usually about 25 min" for a typical duration. */
export const savingsEtaCopy = (eta: SavingsMoveEta): string =>
  eta.remaining ? `${etaLabel(eta.seconds)} left` : `Usually ${etaPhrase(eta.seconds)}`
