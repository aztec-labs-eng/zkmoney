import { WalletError } from "@obsidion/core/errors"
import type { PlatformErrors } from "@obsidion/front-core/headless"
import type { TicketActivation } from "../flows/paylink/ticketContinuation"
import { fmt } from "../fmt"
import copy from "./ticketHold.copy"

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
