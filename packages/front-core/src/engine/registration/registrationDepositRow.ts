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

export interface RegistrationDepositReads {
  live: bigint
  funding: RegistrationFunding | null | undefined
  shown: bigint
  depositAdmitted: boolean
  floor: bigint | undefined
  feeOwed: bigint | undefined
}

export interface RegistrationDepositRow extends RegistrationDepositCredit {
  gross: bigint | undefined
  returned: boolean
  seen: boolean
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
