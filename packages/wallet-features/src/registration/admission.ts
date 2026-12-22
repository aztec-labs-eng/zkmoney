import type {
  PendingRegistrationRecord,
  RecordSet,
  SIPASweep,
  SipaDeposit,
  SipaDeposits,
} from "@obsidion/front-core/headless"
import { signedSchedule, type AskRules } from "./registrationAsk"

type Hex = `0x${string}`

export interface AdmissionRules extends AskRules {
  parseUnits(value: string, decimals: number): bigint
  formatUnits(value: bigint, decimals: number): string
}

export function admissionFloor(
  rules: AskRules,
  record: Pick<PendingRegistrationRecord, "terms">,
): bigint {
  const ask = rules.askedTotal("earned_tag")
  const signed = signedSchedule(record.terms)
  if (signed === undefined) return ask
  const floor = rules.registrationFloor(signed)
  return floor < ask ? floor : ask
}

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

export function depositShown(rules: AdmissionRules, deposit: SipaDeposit | undefined): bigint {
  if (!deposit) return 0n
  const amounts = [
    BigInt(deposit.heldBalance ?? 0),
    ...(deposit.sweeps ?? []).map((sweep) => sweptInRowUnits(rules, sweep)),
    ...(deposit.pendingSweeps ?? []).map((sweep) => BigInt(sweep.amount) + BigInt(sweep.fee ?? 0)),
  ]
  return amounts.reduce((max, amount) => (amount > max ? amount : max), 0n)
}

export function expectsEarned(record: Pick<PendingRegistrationRecord, "terms" | "route">): boolean {
  if (record.terms?.earnedExpected === true) return true
  return record.route !== undefined && record.route !== "paid"
}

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

export const hasDepositAdmission = (
  rules: AdmissionRules,
  deposits: Pick<SipaDeposits, "view">,
  record: PendingRegistrationRecord,
): boolean => admittedIn(rules, deposits.view.get(), record)

export function hasCustody(record: PendingRegistrationRecord): boolean {
  return record.fundedAt !== undefined || record.sweptAt !== undefined
}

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
