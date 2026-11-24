import {
  depositOwed,
  fundsIn,
  type RegistrationStage,
} from "../../core/services/registration/registrationStage"
import type { SipaDeposit } from "../deposits/sipaDeposits"
import type { RecordSet } from "../store/persistentStore"
import type { PendingRegistrationRecord } from "./registrationRecord"
import { refundedAwaitingPayment } from "./registrationForFeed"
import type { RegistrationFunding } from "./registrationFunding"
import {
  registrationDepositCredit,
  registrationDepositGross,
  type RegistrationDepositCredit,
} from "./registrationTerms"

/** What the feed's registration deposit row reads besides its record and stage. */
export interface RegistrationDepositReads {
  /** What the address holds now. */
  live: bigint
  /** Undefined while the funding read is out; null when nothing reached the address. */
  funding: RegistrationFunding | null | undefined
  /** The most the address showed. */
  shown: bigint
  depositAdmitted: boolean
  /** The least the chain accepts, once a schedule prices the registration. */
  floor: bigint | undefined
  /** The fee the deposit covers, once it is known. */
  feeOwed: bigint | undefined
}

/** What the feed's registration deposit row shows: its figures, and whether it shows at all. */
export interface RegistrationDepositRow extends RegistrationDepositCredit {
  gross: bigint | undefined
  /** The deposit was recovered and the registration waits for payment again. */
  returned: boolean
  /** A deposit has been seen at the address, or the registration is past needing one. */
  seen: boolean
  /** The address still owes its deposit. */
  owed: boolean
}

export function registrationDepositRow(
  sipaDeposits: RecordSet<SipaDeposit>,
  record: PendingRegistrationRecord,
  stage: RegistrationStage,
  { live, funding, shown, depositAdmitted, floor, feeOwed }: RegistrationDepositReads,
): RegistrationDepositRow {
  const gross = registrationDepositGross(
    live,
    funding === undefined ? undefined : funding?.normalized ?? 0n,
    shown,
  )
  const returned = refundedAwaitingPayment(sipaDeposits, record)
  const seen =
    returned || depositAdmitted || stage === "registered" || fundsIn(stage) || (gross ?? 0n) > 0n
  return {
    gross,
    returned,
    seen,
    owed: depositOwed(stage),
    ...registrationDepositCredit({ gross, floor, feeOwed }),
  }
}
