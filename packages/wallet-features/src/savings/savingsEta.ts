import type { SavingsMoveEta } from "@obsidion/front-core/headless"
import { etaLabel } from "../withdraw/withdrawalSpeed"

export const etaPhrase = (seconds: number): string => etaLabel(seconds).replace(/^About/, "about")

export const savingsEtaCopy = (eta: SavingsMoveEta): string =>
  eta.remaining ? `${etaLabel(eta.seconds)} left` : `Usually ${etaPhrase(eta.seconds)}`
