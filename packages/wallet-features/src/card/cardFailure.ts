/** The words for a command's failure, from facts only: its kind and its refusal's error code. */
import type { CardFailure } from "../flows/card/cardTransition"
import { fmt } from "../fmt"
import { units } from "./cardSetup"
import copy from "./card.copy"

const REFUSED = copy.withdraw.refused

export function cardFailureWords(failure: CardFailure): string {
  switch (failure.kind) {
    case "amount":
      return copy.errors.amount
    case "overBalance":
      return copy.errors.overBalance
    case "overNote":
      return fmt(copy.withdraw.overNote, { max: units(failure.max) })
    case "consent":
      return copy.disclosures.accept
    case "locked":
      return copy.errors.other
    case "refused": {
      const { status, error, availableUnits } = failure.refusal
      if (error === "INSUFFICIENT_FUNDS" && availableUnits !== undefined) {
        return fmt(REFUSED.INSUFFICIENT_FUNDS, { available: units(availableUnits) })
      }
      if (error === "STALE_DATA") return REFUSED.STALE_DATA
      if (error === "NO_VAULT_DATA") return REFUSED.NO_VAULT_DATA
      if (error === "INVALID_AMOUNT") return REFUSED.INVALID_AMOUNT
      if (error === "paused" || status === 503) return copy.errors.paused
      if (status === 451 || status === 403) return copy.errors.geo
      if (error === "provider_failed") return copy.errors.provider
      return error.length > 0 && status === 409 ? REFUSED.other : copy.errors.other
    }
    case "other":
      return copy.errors.other
  }
}
