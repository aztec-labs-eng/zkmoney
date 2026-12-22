import { bestEffort } from "@obsidion/core/errors"
import type { NameClaimResponse, RegistrationSchedule } from "@obsidion/core/types"
import { parseAbi, zeroAddress, type Address, type PublicClient } from "viem"
import { requireTupleField, type RegistrationFacts } from "./registrationFacts"
import type { PendingRegistrationRecord, RegistrationTerms } from "./registrationRecord"
import { latestRegistration, type RegistrationStore } from "./registrations"

export type TermsWriter = Pick<RegistrationStore, "apply">

export function claimTerms(
  claim: Pick<NameClaimResponse, "hold" | "terms">,
): Pick<RegistrationTerms, "deadline" | "fee" | "minDeposit" | "feeWaived"> {
  return {
    deadline: Number(claim.hold.deadline),
    ...(claim.terms
      ? {
          fee: claim.terms.fee,
          minDeposit: claim.terms.minDeposit,
          feeWaived: claim.terms.reduced,
        }
      : {}),
  }
}

export function quoteExpired(
  terms: Pick<RegistrationTerms, "deadline"> | null | undefined,
  nowMs: number,
): boolean {
  return !!terms && terms.deadline > 0 && nowMs > terms.deadline * 1000
}

export function reservedUntil(
  terms: Pick<RegistrationTerms, "deadline"> | null | undefined,
  nowMs: number,
): number | undefined {
  const endsMs = (terms?.deadline ?? 0) * 1000
  return endsMs > nowMs ? endsMs : undefined
}

export function claimRecord(
  records: readonly PendingRegistrationRecord[],
  account: string | undefined,
  tag?: string,
): PendingRegistrationRecord | null {
  if (account === undefined) return null
  const latest = latestRegistration(
    tag === undefined ? records : records.filter((r) => r.tag.toLowerCase() === tag.toLowerCase()),
    account,
  )
  return latest
}

export function loadRegistrationTerms(
  registrations: Pick<RegistrationStore, "view">,
  account: string | undefined,
  tag?: string,
): RegistrationTerms | null {
  return claimRecord(registrations.view.get().records, account, tag)?.terms ?? null
}

export async function updateRegistrationTerms(
  registrations: TermsWriter,
  record: Pick<PendingRegistrationRecord, "sipaAddress">,
  terms: Partial<RegistrationTerms>,
): Promise<void> {
  await registrations.apply(record.sipaAddress, { type: "termsUpdated", terms })
}

export function committedProverTip(terms: RegistrationTerms | null | undefined): bigint {
  return terms?.proverTip === undefined ? 0n : BigInt(terms.proverTip)
}

export const feeField = (fee: bigint | undefined) =>
  fee === undefined ? {} : { withdrawalFee: fee.toString() }

export async function commitRegistrationProverTip(
  registrations: TermsWriter,
  record: Pick<PendingRegistrationRecord, "sipaAddress" | "terms">,
  tip: bigint,
  speed: "standard" | "faster",
  withdrawalFee: bigint | undefined,
): Promise<void> {
  const { terms } = record
  const fee = feeField(withdrawalFee)
  if (
    !terms ||
    (terms.proverTip === tip.toString() &&
      terms.speed === speed &&
      terms.withdrawalFee === fee.withdrawalFee)
  )
    return
  await updateRegistrationTerms(registrations, record, { proverTip: tip.toString(), speed, ...fee })
}

export function registrationDepositGross(
  live: bigint,
  fundedTotal: bigint | undefined,
  stamped: bigint,
): bigint | undefined {
  if (live > 0n) return live
  if (fundedTotal === undefined) return stamped > 0n ? stamped : undefined
  return fundedTotal > stamped ? fundedTotal : stamped
}

const REGISTRY_PARAMS_ABI = parseAbi([
  "function REGISTRATION_MIN() view returns (uint256)",
  "function REGISTRATION_FEE() view returns (uint256)",
])

const REGISTRY_CONTROLLER_ABI = parseAbi([
  "function registrationController() view returns (address)",
])

export async function scheduleSource(
  { chain }: RegistrationFacts,
  client: PublicClient,
): Promise<Address> {
  const registry = requireTupleField(await chain.oxideTuple.read(), "registry") as Address
  const controller = await bestEffort(
    "unknown",
    client.readContract({
      address: registry,
      abi: REGISTRY_CONTROLLER_ABI,
      functionName: "registrationController",
    }),
  )
  return controller && controller !== zeroAddress ? controller : registry
}

export async function readRegistrationSchedule(
  page: RegistrationFacts,
): Promise<RegistrationSchedule> {
  const client = page.chain.l1Client()
  const address = await scheduleSource(page, client)
  const [min, fee] = await Promise.all([
    client.readContract({ address, abi: REGISTRY_PARAMS_ABI, functionName: "REGISTRATION_MIN" }),
    client.readContract({ address, abi: REGISTRY_PARAMS_ABI, functionName: "REGISTRATION_FEE" }),
  ])
  return { min, fee }
}

export interface RegistrationDepositCredit {
  credit?: bigint
  short: boolean
}

export function registrationDepositCredit(input: {
  gross?: bigint
  floor: bigint | undefined
  feeOwed: bigint | undefined
}): RegistrationDepositCredit {
  const { gross, floor, feeOwed } = input
  if (gross === undefined || floor === undefined || feeOwed === undefined) return { short: false }
  if (gross < floor) return { short: true }
  return { credit: gross > feeOwed ? gross - feeOwed : 0n, short: false }
}
