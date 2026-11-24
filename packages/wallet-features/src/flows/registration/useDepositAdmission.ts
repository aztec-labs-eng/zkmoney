// Whether a registration's deposit buys entry to the wallet, as the session's deposits hold it: the
// view hooks over the admission rules.

import { selectSipaDeposit, type PendingRegistrationRecord } from "@obsidion/front-core"
import { useStore } from "@obsidion/front-core/react"
import { admittedIn, depositShown } from "@obsidion/wallet-features/registration/admission"
import { useSession } from "../../session/session"
import { admissionRules } from "./askRules"

export const useDepositAdmission = (record: PendingRegistrationRecord | null): boolean =>
  useStore(useSession().sipaDeposits.view, (view) => admittedIn(admissionRules, view, record))

/** What the record's address showed, as the session's deposits hold it. */
export const useDepositShown = (record: Pick<PendingRegistrationRecord, "sipaAddress"> | null) =>
  useStore(useSession().sipaDeposits.view, (view) =>
    depositShown(admissionRules, record ? selectSipaDeposit(view, record.sipaAddress) : undefined),
  )
