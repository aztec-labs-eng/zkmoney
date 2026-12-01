// What the registration deposit's detail and sheet offer of its address, over the record and what
// reached the address.
import {
  depositOwed,
  fundsIn,
  isTerminalRegistrationPhase,
  registrationAddressPublished,
  registrationNeedsRefund,
  type PendingRegistrationRecord,
  type RegistrationStage,
  type RegistrationTerms,
} from "@obsidion/front-core/headless"

/**
 * Whether the record's address waits for its broadcast before a surface offers it: this browser
 * holds a passkey no authenticator returns (a backup, or a sign-up passkey that stores nothing), and
 * only the recovery entries the broadcast writes let another browser rebuild the address.
 */
export function selectRegistrationAddressWithheld(record: PendingRegistrationRecord): boolean {
  if (registrationAddressPublished(record)) return false
  return record.backup !== undefined || record.nonDiscoverable === true
}

/**
 * What the registration deposit's detail offers: a refund, the publishing row, the pay block, and
 * whether its record row offers the address to copy.
 */
export function selectRegistrationDeposit<Pay>(
  record: PendingRegistrationRecord,
  terms: RegistrationTerms | null,
  stage: RegistrationStage | undefined,
  {
    depositAdmitted,
    refunded,
    seen,
    pay,
  }: {
    depositAdmitted: boolean
    refunded: boolean
    seen: bigint
    /** The ask the pay block shows, while the address still needs funds. */
    pay?: Pay
  },
  sweepFee?: bigint,
) {
  const reached = depositAdmitted || refunded
  const needsRefund = registrationNeedsRefund(record, terms, reached, seen, sweepFee)
  const closed = isTerminalRegistrationPhase(record.phase) || record.sweptAt !== undefined
  const withheld = selectRegistrationAddressWithheld(record)
  // While the address still takes funds, its only copy is the pay block's, which the limits and
  // capacity gate; the record row shows the address without offering it. A withheld address is
  // offered once its broadcast lands.
  const fundingOpen = !!stage && depositOwed(stage) && !depositAdmitted && !needsRefund && !withheld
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
    fundingOpen,
    pay: fundingOpen ? pay : undefined,
    addressOffered: !fundingOpen && !withheld,
  }
}
