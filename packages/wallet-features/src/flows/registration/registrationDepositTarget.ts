/**
 * The open registration's address as the deposit screen's target: its sweep takes the
 * registration's fee and needs its floor, and what is seen there feeds the registration.
 */
import type { Address } from "viem"
import {
  derived,
  registrationMintedBy,
  registrationPayment,
  selectSipaDeposit,
  type Page,
  type PageChainCore,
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
  page: Pick<Page, "platform"> & { chain: Pick<PageChainCore, "oxideTuple"> }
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
 * on its broadcast or the deployment does not mint it, paused while registrations are, which price
 * nothing to ask, and sending while a transfer this wallet saved to it may still land.
 */
export function registrationDepositTarget(
  session: RegistrationTargetReads,
): ReadonlyStore<DepositTarget | undefined> {
  const { registrationAsk, owedRegistration, identity, sipaDeposits, page } = session
  const rules = page.platform.registrationAsks.admissionRules
  return derived(
    [registrationAsk, owedRegistration, identity, sipaDeposits.view, page.chain.oxideTuple],
    (facts, owed, { value }, deposits, tuple): DepositTarget | undefined => {
      const name = value?.handle
      if (!facts || owed?.needsCheck !== false || !name) return undefined
      const { record } = facts
      const ask = selectRegistrationAsk(facts, rules)
      const deposit = selectSipaDeposit(deposits, record.sipaAddress)
      // An address that names its factory is the deployment's own only once the deployment says so.
      const foreign =
        deposit?.origin?.sipaFactory !== undefined &&
        (tuple.status !== "ready" || registrationMintedBy(deposit, tuple.value) === false)
      return {
        kind: "registration",
        address: {
          address: record.sipaAddress as Address,
          name,
          publishing: !facts.published,
          withheld: selectRegistrationAddressWithheld(record, deposit, deposits.loaded, foreign),
          paused: selectRegistrationsPaused(facts),
          // An earlier build's pay block saved its transfer and dropped the send hold before the
          // receipt: it may still land until the address holds the ask.
          sending:
            registrationPayment(record.sipaAddress, record, { status: "none" }) === "check" &&
            !(ask?.total !== undefined && ask.seen >= ask.total),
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
