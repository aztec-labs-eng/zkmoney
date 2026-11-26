/**
 * The open registration's address as the deposit screen's target: its sweep takes the
 * registration's fee and needs its floor, and what is seen there feeds the registration.
 */
import type { Address } from "viem"
import {
  derived,
  type Page,
  type ReadonlyStore,
  type RegistrationRecovery,
  type Session,
} from "@obsidion/front-core/headless"
import { admittedIn } from "../../registration/admission"
import { selectRegistrationAsk } from "../../registration/registrationAskView"
import type { DepositTarget } from "../../sipa/depositTarget"
import { registrationOwed, type OpenRegistrationReads } from "./openRegistration"
import { owedRegistration } from "./owedRegistration"

export type RegistrationTargetReads = OpenRegistrationReads &
  Pick<Session, "registrationAsk"> & {
    registrationRecovery: Pick<RegistrationRecovery, "refunded">
    page: Pick<Page, "wallClock" | "platform">
  }

const sameTarget = (a: DepositTarget | undefined, b: DepositTarget | undefined) =>
  a === b ||
  (a !== undefined &&
    b !== undefined &&
    a.address.address === b.address.address &&
    a.address.name === b.address.name &&
    a.address.publishing === b.address.publishing &&
    a.fee === b.fee &&
    a.floor === b.floor &&
    a.ask === b.ask &&
    a.held === b.held)

/**
 * The registration's target while it owes its deposit and the deposit screen may ask for it, under
 * the wallet's name. The pending step resolves the rest first.
 */
export function registrationDepositTarget(
  session: RegistrationTargetReads,
): ReadonlyStore<DepositTarget | undefined> {
  const { registrationAsk, identity, registrations, sipaDeposits, page } = session
  const rules = page.platform.registrationAsks.admissionRules
  return derived(
    [
      registrationAsk,
      registrationOwed(session),
      identity,
      registrations.view,
      sipaDeposits.view,
      page.wallClock,
    ],
    (facts, owed, { value }, _view, deposits, now): DepositTarget | undefined => {
      const name = value?.handle
      if (!facts || !owed || !name) return undefined
      const { record } = facts
      const reads = {
        terms: facts.terms,
        stalled: false,
        admitted: admittedIn(rules, deposits, record),
        refunded: session.registrationRecovery.refunded(record),
      }
      if (owedRegistration(record, reads, now)?.needsCheck !== false) return undefined
      const ask = selectRegistrationAsk(facts, rules)
      return {
        kind: "registration",
        address: { address: record.sipaAddress as Address, name, publishing: !facts.published },
        fee: ask?.spent,
        floor: ask?.floor,
        ask: ask?.total,
        held: ask?.seen,
      }
    },
    sameTarget,
  )
}
