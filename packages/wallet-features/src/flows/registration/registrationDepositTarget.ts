/**
 * The open registration's address as the deposit screen's target: its sweep takes the
 * registration's fee and needs its floor, and what is seen there feeds the registration.
 */
import type { Address } from "viem"
import { DEFAULT_DECIMALS } from "@obsidion/core/constants"
import {
  bridgeInLanding,
  derived,
  registrationPayment,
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
  "registrationAsk" | "owedRegistration" | "identity" | "sipaDeposits" | "bridgeIns"
> & {
  page: Pick<Page, "platform" | "wallClock">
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
    a.address.sending === b.address.sending &&
    a.fee === b.fee &&
    a.floor === b.floor &&
    a.ask === b.ask &&
    a.held === b.held)

/**
 * The registration's target while the owed registration lets the deposit screen ask for it, under
 * the wallet's name. The pending step resolves the rest first. Its address is withheld while it waits
 * on its broadcast, paused while registrations are, which price nothing to ask, and sending while
 * a transfer or a bridge-in this wallet saved to it may still land.
 */
export function registrationDepositTarget(
  session: RegistrationTargetReads,
): ReadonlyStore<DepositTarget | undefined> {
  const { registrationAsk, owedRegistration, identity, sipaDeposits, bridgeIns, page } = session
  const rules = page.platform.registrationAsks.admissionRules
  return derived(
    [
      registrationAsk,
      owedRegistration,
      identity,
      sipaDeposits.view,
      bridgeIns.list,
      page.wallClock,
    ],
    (facts, owed, { value }, deposits, bridged, now): DepositTarget | undefined => {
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
          // An earlier build's pay block saved its transfer and dropped the send hold before the
          // receipt: it may still land until the address holds the ask.
          sending:
            (registrationPayment(record.sipaAddress, record, { status: "none" }) === "check" &&
              !(ask?.total !== undefined && ask.seen >= ask.total)) ||
            // Unread, a bridge-in from an earlier tab may be on its way. The ask is priced in the
            // registration token, at its default decimals.
            !bridged.hydrated ||
            bridgeInLanding(
              bridged.records,
              record.sipaAddress,
              ask?.seen ?? 0n,
              DEFAULT_DECIMALS,
              now,
            ),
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
