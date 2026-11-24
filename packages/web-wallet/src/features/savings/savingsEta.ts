/** The words of a Savings move's time note. */
import type { SavingsMoveEta } from "@obsidion/front-core"
import { etaLabel } from "@obsidion/wallet-features/withdraw/withdrawalSpeed"

/** "about 25 min", to follow other words. */
export const etaPhrase = (seconds: number): string => etaLabel(seconds).replace(/^About/, "about")

/** "About 12 min left" while a leg counts down, "Usually about 25 min" for a typical duration. */
export const savingsEtaCopy = (eta: SavingsMoveEta): string =>
  eta.remaining ? `${etaLabel(eta.seconds)} left` : `Usually ${etaPhrase(eta.seconds)}`
