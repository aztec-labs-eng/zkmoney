/**
 * A ticket signup's split as its surfaces show it: the speed choice a tap commits, and the quote of
 * what the link pays to the registration and what the person receives.
 */
import type { RegistrationSchedule } from "@obsidion/core/types"
import { ticketSignupFunding, type TicketSignupStash } from "@obsidion/front-core/headless"
import { paylinkSignupQuote, type PaylinkSignupQuote } from "../../paylink/paylinkSignupQuote"
import { ticketSplitFigures, ticketSplitSchedule } from "../../paylink/ticketSplit"
import type { WithdrawalSpeed } from "../../withdraw/withdrawalSpeed"
import { useActiveWithdrawalFee } from "../withdraw/useActiveWithdrawalFee"
import { useRegistrationSpeed, type RegistrationSpeed } from "./useRegistrationSpeed"

export function useTicketSplit(
  session: Parameters<typeof useActiveWithdrawalFee>[0] &
    Parameters<typeof useRegistrationSpeed>[0],
  i: {
    stash: TicketSignupStash | null
    /** The signed schedule pricing the registration, when one does. */
    schedule?: RegistrationSchedule
    sweepFee?: bigint
    initialSpeed?: WithdrawalSpeed
    /** The signup has not made its passkey yet. */
    beforePasskey: boolean
    /** The tag is free: `ticketTagWaived`'s. */
    waived: boolean
    /** A dev build's preview: nothing is read, and the split has no tip or fee. */
    preview: boolean
  },
): { speed: RegistrationSpeed; quote?: PaylinkSignupQuote } {
  const active = !i.preview && i.stash !== null
  const schedule = ticketSplitSchedule(i.stash, i.schedule)
  const withdrawalFee = useActiveWithdrawalFee(session, active)
  const speed = useRegistrationSpeed(session, {
    active,
    noteAmount: i.stash?.amount !== undefined ? BigInt(i.stash.amount) : undefined,
    schedule,
    withdrawalFee,
    initialSpeed: i.initialSpeed,
  })
  const figures = ticketSplitFigures({
    stash: i.stash,
    schedule,
    sweepFee: i.sweepFee,
    proverTip: i.preview ? 0n : speed.proverTip,
    withdrawalFee: i.preview ? 0n : withdrawalFee,
    beforePasskey: i.beforePasskey,
    waived: i.waived,
  })
  return {
    speed,
    quote: figures && paylinkSignupQuote({ ...figures, funding: ticketSignupFunding(figures) }),
  }
}
