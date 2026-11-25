// Whether a registration's deposit buys entry to the wallet, as the session's deposits hold it: the
// view hooks over the admission rules.

import {
  selectSipaDeposit,
  type Page,
  type PendingRegistrationRecord,
  type Session,
} from "@obsidion/front-core/headless"
import { useStore } from "@obsidion/front-core/react"
import { admittedIn, depositShown } from "../../registration/admission"

export const useDepositAdmission = (
  { sipaDeposits, page }: Pick<Session, "sipaDeposits"> & { page: Pick<Page, "platform"> },
  record: PendingRegistrationRecord | null,
): boolean =>
  useStore(sipaDeposits.view, (view) =>
    admittedIn(page.platform.registrationAsks.admissionRules, view, record),
  )

/** What the record's address showed, as the session's deposits hold it. */
export const useDepositShown = (
  { sipaDeposits, page }: Pick<Session, "sipaDeposits"> & { page: Pick<Page, "platform"> },
  record: Pick<PendingRegistrationRecord, "sipaAddress"> | null,
) =>
  useStore(sipaDeposits.view, (view) =>
    depositShown(
      page.platform.registrationAsks.admissionRules,
      record ? selectSipaDeposit(view, record.sipaAddress) : undefined,
    ),
  )
