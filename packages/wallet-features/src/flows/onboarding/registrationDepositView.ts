import {
  depositOwed,
  fundsIn,
  type RegistrationStage,
} from "../../core/services/registration/registrationStage"
import { registrationNeedsRefund } from "../../oxide/registrationRefunds"
import {
  isTerminalRegistrationPhase,
  type PendingRegistrationRecord,
  type RegistrationTerms,
} from "./registrationRecord"
import { registrationAddressPublished, registrationAddressWithheld } from "./registrationReads"

/** What the registration deposit's detail offers: a refund, the publishing row, the pay block. */
export function registrationDepositState(
  record: PendingRegistrationRecord,
  terms: RegistrationTerms | null,
  stage: RegistrationStage | undefined,
  {
    depositAdmitted,
    refunded,
    seen,
  }: { depositAdmitted: boolean; refunded: boolean; seen: bigint },
  sweepFee?: bigint,
) {
  const reached = depositAdmitted || refunded
  const needsRefund = registrationNeedsRefund(record, terms, reached, seen, sweepFee)
  const closed = isTerminalRegistrationPhase(record.phase) || record.sweptAt !== undefined
  const withheld = registrationAddressWithheld(record)
  return {
    needsRefund,
    // Once funds wait on it, or while the address waits on it; one whose deposit must be recovered
    // instead is not published.
    publishing:
      !!stage &&
      (fundsIn(stage) || withheld) &&
      !needsRefund &&
      !registrationAddressPublished(record) &&
      !closed,
    // While the address still takes funds, its only copy is the pay block's, which the limits and
    // capacity gate; the record row shows the address without offering it. A withheld address is
    // offered once its broadcast lands.
    fundingOpen: !!stage && depositOwed(stage) && !depositAdmitted && !needsRefund && !withheld,
  }
}
