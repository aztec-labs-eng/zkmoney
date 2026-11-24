import { WalletError } from "@obsidion/core/errors"
import type { PlatformErrors } from "@obsidion/front-core/headless"
import type { TicketActivation } from "../engine/paylink/ticketContinuation"
import { fmt } from "../fmt"
import copy from "./ticketHold.copy"

const FUNDING_REFUSALS: Record<string, string> = copy.funding

/** Words for a claim the registration's funding refused; undefined for any other error. */
export function fundingRefusalCopy(err: unknown): string | undefined {
  if (!(err instanceof Error) || err.name !== "RegistrationFundingError") return undefined
  const reason = (err as Error & { reason?: string }).reason ?? ""
  return FUNDING_REFUSALS[reason] ?? copy.fundingOther
}

/**
 * Why a claim surface holds a ticket-funded claim, for the sheet; nothing for a ready one. A refused
 * ticket reads as its error does, in the front's words.
 */
export function ticketHoldNotice(
  errors: Pick<PlatformErrors, "words">,
  state: TicketActivation["state"],
  tag: string,
): string | undefined {
  switch (state) {
    case "blocked":
      return errors.words(new WalletError("registration.ticketRefused"))
    case "renew":
      return fmt(copy.renew, { tag })
    case "submitted":
      return fmt(copy.submitted, { tag })
    default:
      return undefined
  }
}
