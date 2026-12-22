import {
  fundsIn,
  isTerminalRegistrationPhase,
  registrationAddressPublished,
  registrationNeedsRefund,
  type PendingRegistrationRecord,
  type RegistrationStage,
  type RegistrationTerms,
} from "@obsidion/front-core/headless"

export function selectRegistrationDeposit(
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
  return {
    needsRefund,
    publishing:
      !!stage && fundsIn(stage) && !registrationAddressPublished(record) && !needsRefund && !closed,
  }
}
