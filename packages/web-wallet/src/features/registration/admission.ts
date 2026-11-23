// Whether a registration's deposit buys entry to the wallet: what its address holds, or what a
// sweep took from it, against the admission floor. It follows the funds, so a refund that empties the
// address ends it, and a sign-out does not.

import {
  selectSipaDeposit,
  type PendingRegistrationRecord,
  type RecordSet,
  type SIPASweep,
  type SipaDeposit,
  type SipaDeposits,
} from "@obsidion/front-core"
import { useStore } from "@obsidion/front-core/react"
import type { Hex } from "viem"
import { useSession } from "../../session/session"
import { admissionRules } from "./askRules"
import { signedSchedule, type AskRules } from "./registrationAsk"

/** What the admission rules read of their front: the quote's, and viem's unit conversions. */
export interface AdmissionRules extends AskRules {
  parseUnits(value: string, decimals: number): bigint
  formatUnits(value: bigint, decimals: number): string
}

/**
 * What a deposit must reach to buy entry to the wallet: the lower of this registration's own
 * signed floor and what an earned tag is asked to deposit. A deposit the sweep would take admits,
 * and so does one at the figure the campaign asked for, whatever the signed schedule prices.
 */
export function admissionFloor(
  rules: AskRules,
  record: Pick<PendingRegistrationRecord, "terms">,
): bigint {
  const ask = rules.askedTotal("earned_tag")
  const signed = signedSchedule(record.terms)
  // Without a usable signed schedule the ask stands.
  if (signed === undefined) return ask
  const floor = rules.registrationFloor(signed)
  return floor < ask ? floor : ask
}

/** What a sweep took, in the units of the row it settled on, which `heldBalance` and the floor use. */
function sweptInRowUnits(rules: AdmissionRules, sweep: SIPASweep): bigint {
  const { grossAmount, fundingTokenDecimals, tokenDecimals } = sweep
  if (
    grossAmount === undefined ||
    fundingTokenDecimals === undefined ||
    tokenDecimals === undefined
  )
    return BigInt(sweep.netAmount) + BigInt(sweep.fee ?? 0)
  return rules.parseUnits(
    rules.formatUnits(BigInt(grossAmount), fundingTokenDecimals),
    tokenDecimals,
  )
}

/** The most the address showed: its held balance, or what one of its sweeps took. */
export function depositShown(rules: AdmissionRules, deposit: SipaDeposit | undefined): bigint {
  if (!deposit) return 0n
  const amounts = [
    BigInt(deposit.heldBalance ?? 0),
    ...(deposit.sweeps ?? []).map((sweep) => sweptInRowUnits(rules, sweep)),
    // A sweep seen and not yet claimed holds its credit and fee in the row's units already.
    ...(deposit.pendingSweeps ?? []).map((sweep) => BigInt(sweep.amount) + BigInt(sweep.fee ?? 0)),
  ]
  return amounts.reduce((max, amount) => (amount > max ? amount : max), 0n)
}

/** The registration is at the earned price: its quote expects it, or its tag was not bought. */
export function expectsEarned(record: Pick<PendingRegistrationRecord, "terms" | "route">): boolean {
  if (record.terms?.earnedExpected === true) return true
  return record.route !== undefined && record.route !== "paid"
}

/** Only a registration at the earned price is admitted at the earned ask. */
export function depositAdmitted(
  rules: AdmissionRules,
  record: Pick<PendingRegistrationRecord, "terms" | "route">,
  deposit: SipaDeposit | undefined,
): boolean {
  return (
    deposit !== undefined &&
    expectsEarned(record) &&
    depositShown(rules, deposit) >= admissionFloor(rules, record)
  )
}

/** False until the session's deposits load, so a loaded view never takes an entry back. */
export function admittedIn(
  rules: AdmissionRules,
  view: RecordSet<SipaDeposit>,
  record: PendingRegistrationRecord | null,
): boolean {
  if (!record || !view.loaded) return false
  const key = record.sipaAddress.toLowerCase()
  return depositAdmitted(
    rules,
    record,
    view.records.find((r) => r.sipaAddress.toLowerCase() === key),
  )
}

export const useDepositAdmission = (record: PendingRegistrationRecord | null): boolean =>
  useStore(useSession().sipaDeposits.view, (view) => admittedIn(admissionRules, view, record))

/** What the record's address showed, as the session's deposits hold it. */
export const useDepositShown = (record: Pick<PendingRegistrationRecord, "sipaAddress"> | null) =>
  useStore(useSession().sipaDeposits.view, (view) =>
    depositShown(admissionRules, record ? selectSipaDeposit(view, record.sipaAddress) : undefined),
  )

export const hasDepositAdmission = (
  rules: AdmissionRules,
  deposits: Pick<SipaDeposits, "view">,
  record: PendingRegistrationRecord,
): boolean => admittedIn(rules, deposits.view.get(), record)

/** The name is coming: an L1 deposit landed at the SIPA (funded) or the relayer already swept it. */
export function hasCustody(record: PendingRegistrationRecord): boolean {
  return record.fundedAt !== undefined || record.sweptAt !== undefined
}

/**
 * The entry a verified refund carries onto the replacement record, where it outlives sign-outs.
 * The refunded address can never show the deposit again, so the amount is checked here: a refund
 * short of the admission floor restarts the registration but buys no entry.
 */
export function refundedEntry(
  rules: AskRules,
  record: Pick<PendingRegistrationRecord, "terms" | "sipaAddress">,
  refund: { amount: bigint; txHash: Hex },
): PendingRegistrationRecord["refundedEntry"] {
  if (refund.amount < admissionFloor(rules, record)) return undefined
  return {
    sipaAddress: record.sipaAddress,
    recoveryTxHash: refund.txHash,
    amount: refund.amount.toString(),
  }
}
