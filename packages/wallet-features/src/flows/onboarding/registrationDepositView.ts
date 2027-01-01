// What the registration deposit's detail shows of its address, over the record and what reached
// the address.
import {
  fundsIn,
  isTerminalRegistrationPhase,
  registrationAddressPublished,
  registrationNeedsRefund,
  type PendingRegistrationRecord,
  type RegistrationStage,
  type RegistrationTerms,
} from "@obsidion/front-core/headless"

/**
 * What the registration deposit's detail shows: whether its deposit needs a refund, and the
 * publishing row. While the deposit is owed, the deposit screen's sheet asks for it. `rowFee` is
 * what the forwarding table's row demands of a committed fee.
 */
export function selectRegistrationDeposit(
  record: PendingRegistrationRecord,
  terms: RegistrationTerms | null,
  stage: RegistrationStage | undefined,
  {
    depositAdmitted,
    refunded,
    seen,
  }: { depositAdmitted: boolean; refunded: boolean; seen: bigint },
  rowFee?: bigint,
) {
  const reached = depositAdmitted || refunded
  const needsRefund = registrationNeedsRefund(record, terms, reached, seen, rowFee)
  const closed = isTerminalRegistrationPhase(record.phase) || record.sweptAt !== undefined
  return {
    needsRefund,
    // Funds wait on an address not yet published; one whose deposit must be recovered instead is
    // not published.
    publishing:
      !!stage && fundsIn(stage) && !registrationAddressPublished(record) && !needsRefund && !closed,
  }
}
