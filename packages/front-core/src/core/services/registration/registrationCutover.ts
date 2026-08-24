/**
 * Cutover classification for SIPA-derivation changes (docs/proposals/sipa-intents.md): a fresh
 * deploy moves the CREATE2 derivation, so a persisted record's address may belong to a retired
 * scheme. Funds follow the address, so the split is by custody: an address that has (or may have)
 * money drains to terminal under its original derivation — the old relayer keeps serving in-flight
 * pre-cutover SIPAs through the coexistence window — while a clean one re-derives by re-running the
 * claim under the current scheme. Pure classification; acting on it is the caller's.
 */

import {
  isTerminalRegistrationPhase,
  type PendingRegistrationRecord,
} from "./PendingRegistrationStore"

/** The scheme an unstamped record was derived under (every record before the stamp existed). */
export const LEGACY_REGISTRATION_SCHEME = "registration-v1"

export function recordDerivationScheme(
  record: Pick<PendingRegistrationRecord, "derivation">,
): string {
  return record.derivation?.scheme ?? LEGACY_REGISTRATION_SCHEME
}

export type CutoverAction = "drain" | "rederive" | "untouched"

export interface CutoverPlan {
  /** Money is (or may be) at the retired address: track under the original derivation to terminal. */
  drain: PendingRegistrationRecord[]
  /** Clean awaiting_deposit under a retired scheme: re-claim for a current-scheme address. */
  rederive: PendingRegistrationRecord[]
  untouched: PendingRegistrationRecord[]
}

/** The record itself says funds touched the address; a live balance the caller saw counts too. */
function custodial(
  record: PendingRegistrationRecord,
  fundsSeen?: (record: PendingRegistrationRecord) => boolean,
): boolean {
  return (
    record.fundedAt !== undefined ||
    record.sweptAt !== undefined ||
    record.fundingTxHash !== undefined ||
    (fundsSeen?.(record) ?? false)
  )
}

export function classifyRegistrationCutover(
  records: readonly PendingRegistrationRecord[],
  opts: {
    /** The scheme the live deployment derives with. */
    currentScheme: string
    /** Optional live-balance check for addresses the record has not stamped yet. */
    fundsSeen?: (record: PendingRegistrationRecord) => boolean
  },
): CutoverPlan {
  const plan: CutoverPlan = { drain: [], rederive: [], untouched: [] }
  for (const record of records) {
    if (
      isTerminalRegistrationPhase(record.phase) ||
      recordDerivationScheme(record) === opts.currentScheme
    ) {
      plan.untouched.push(record)
    } else if (custodial(record, opts.fundsSeen)) {
      plan.drain.push(record)
    } else {
      plan.rederive.push(record)
    }
  }
  return plan
}
