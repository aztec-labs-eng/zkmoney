import errorWords from "../errorCatalog.copy"
import { failureCodeOf } from "../operations/operations"
import copy from "./screeningRefusal.copy"

/**
 * The notice for an exit refused at Confirm because Predicate didn't answer: nothing was sent, and
 * its button confirms again, which asks Predicate again. Undefined for any other failure.
 */
export function screeningRefusal(error: unknown, confirm: () => void) {
  if (failureCodeOf(error) !== "screening.unavailable") return undefined
  return {
    title: copy.title,
    message: errorWords["screening.unavailable"],
    retry: { label: copy.retry, run: confirm },
  }
}
