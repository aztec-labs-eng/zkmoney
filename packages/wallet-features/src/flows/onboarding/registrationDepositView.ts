// What the registration deposit's detail offers of its address, over the record and what reached
// the address.
import {
  depositOwed,
  fundsIn,
  isTerminalRegistrationPhase,
  registrationAddressPublished,
  registrationNeedsRefund,
  type PendingRegistrationRecord,
  type RegistrationStage,
  type RegistrationTerms,
  type SipaDeposit,
} from "@obsidion/front-core/headless"
import { selectRegistrationAddressWithheld } from "../../registration/registrationAddress"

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
    deposit,
    loaded,
    pay,
  }: {
    depositAdmitted: boolean
    refunded: boolean
    seen: bigint
    /** The address's record on the deposit rail, which holds its broadcast. */
    deposit: Pick<SipaDeposit, "broadcast"> | undefined
    /** The deposits have loaded, so `deposit` is known. */
    loaded: boolean
    /** The ask the pay block shows, while the address still needs funds. */
    pay?: Pay
  },
  sweepFee?: bigint,
) {
  const reached = depositAdmitted || refunded
  const needsRefund = registrationNeedsRefund(record, terms, reached, seen, sweepFee)
  const closed = isTerminalRegistrationPhase(record.phase) || record.sweptAt !== undefined
  const withheld = selectRegistrationAddressWithheld(record, deposit, loaded)
  // While the address still takes funds, its only copy is the pay block's, which the limits and
  // capacity gate; the record row shows the address without offering it. A withheld address is
  // offered once its broadcast lands.
  const fundingOpen = !!stage && depositOwed(stage) && !depositAdmitted && !needsRefund && !withheld
  return {
    needsRefund,
    // Once funds wait on an address not yet published, or while a withheld address waits on its
    // broadcast; one whose deposit must be recovered instead is not published.
    publishing:
      !!stage &&
      (withheld || (fundsIn(stage) && !registrationAddressPublished(record))) &&
      !needsRefund &&
      !closed,
    fundingOpen,
    pay: fundingOpen ? pay : undefined,
    addressOffered: !fundingOpen && !withheld,
  }
}
