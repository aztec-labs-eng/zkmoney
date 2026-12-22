import { WalletError } from "@obsidion/core/errors"
import type { PlatformErrors } from "@obsidion/front-core/headless"
import type { TicketActivation } from "../flows/paylink/ticketContinuation"
import { fmt } from "../fmt"
import copy from "./ticketHold.copy"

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
