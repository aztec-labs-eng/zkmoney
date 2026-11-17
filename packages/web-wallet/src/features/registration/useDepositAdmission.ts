import {
  depositShown,
  selectDepositAdmission,
  selectSipaDeposit,
  useStore,
  type PendingRegistrationRecord,
} from "@obsidion/front-core"
import { registrationAsks } from "../../config/registrationAsks"
import { useSession } from "../../session/session"

export const useDepositAdmission = (record: PendingRegistrationRecord | null): boolean =>
  useStore(useSession().sipaDeposits.view, (view) =>
    selectDepositAdmission(view, record, registrationAsks),
  )

/** What the record's address showed, as the session's deposits hold it. */
export const useDepositShown = (record: Pick<PendingRegistrationRecord, "sipaAddress"> | null) =>
  useStore(useSession().sipaDeposits.view, (view) =>
    depositShown(record ? selectSipaDeposit(view, record.sipaAddress) : undefined),
  )
