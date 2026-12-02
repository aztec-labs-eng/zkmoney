/**
 * The open registration's address as the deposit screen's target: its sweep takes the
 * registration's fee and needs its floor, and what is seen there feeds the registration.
 */
import type { Address } from "viem"
import {
  derived,
  selectSipaDeposit,
  type Page,
  type ReadonlyStore,
  type Session,
} from "@obsidion/front-core/headless"
import { selectRegistrationAddressWithheld } from "../../registration/registrationAddress"
import {
  selectRegistrationAsk,
  selectRegistrationsPaused,
} from "../../registration/registrationAskView"
import type { DepositTarget } from "../../sipa/depositTarget"

export type RegistrationTargetReads = Pick<
  Session,
  "registrationAsk" | "owedRegistration" | "identity" | "sipaDeposits"
> & {
  page: Pick<Page, "platform">
}

const sameTarget = (a: DepositTarget | undefined, b: DepositTarget | undefined) =>
  a === b ||
  (a !== undefined &&
    b !== undefined &&
    a.address.address === b.address.address &&
    a.address.name === b.address.name &&
    a.address.publishing === b.address.publishing &&
    a.address.withheld === b.address.withheld &&
    a.address.paused === b.address.paused &&
    a.fee === b.fee &&
    a.floor === b.floor &&
    a.ask === b.ask &&
    a.held === b.held)

/**
 * The registration's target while the owed registration lets the deposit screen ask for it, under
 * the wallet's name. The pending step resolves the rest first. Its address is withheld while it waits
 * on its broadcast, and paused while registrations are, which price nothing to ask.
 */
export function registrationDepositTarget(
  session: RegistrationTargetReads,
): ReadonlyStore<DepositTarget | undefined> {
  const { registrationAsk, owedRegistration, identity, sipaDeposits, page } = session
  const rules = page.platform.registrationAsks.admissionRules
  return derived(
    [registrationAsk, owedRegistration, identity, sipaDeposits.view],
    (facts, owed, { value }, deposits): DepositTarget | undefined => {
      const name = value?.handle
      if (!facts || owed?.needsCheck !== false || !name) return undefined
      const { record } = facts
      const ask = selectRegistrationAsk(facts, rules)
      return {
        kind: "registration",
        address: {
          address: record.sipaAddress as Address,
          name,
          publishing: !facts.published,
          withheld: selectRegistrationAddressWithheld(
            record,
            selectSipaDeposit(deposits, record.sipaAddress),
            deposits.loaded,
          ),
          paused: selectRegistrationsPaused(facts),
        },
        fee: ask?.spent,
        floor: ask?.floor,
        ask: ask?.total,
        held: ask?.seen,
      }
    },
    sameTarget,
  )
}
