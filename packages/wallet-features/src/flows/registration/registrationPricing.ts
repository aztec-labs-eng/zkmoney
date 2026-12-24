/** What the chain says of a registration's fee: one read per session, made once something asks. */
import { REGISTRATION_SWEEP_FEE } from "@obsidion/core/constants"
import type { RegistrationSchedule } from "@obsidion/core/types"
import type { PricingReads, QueryEntry, QueryFactory } from "@obsidion/front-core/headless"
import { reportShortAsk, type AskRules } from "../../registration/registrationAsk"

const BACKOFF = { baseMs: 2_000, maxMs: 30_000 }

export interface RegistrationPricing {
  /** What the forwarding table's row demands of a committed fee. Only recovery judges by it. */
  registrationRowFee: QueryEntry<bigint>
  /** Null where the deployment takes no registration by deposit: its fee is under what every
   *  registration pays. */
  registrationSchedule: QueryEntry<RegistrationSchedule | null>
}

/** The session's pricing queries; a schedule read under `rules`' standard ask is reported. */
export function registrationPricing(
  query: QueryFactory,
  reads: PricingReads,
  rules: AskRules,
): RegistrationPricing {
  const registrationRowFee = query<[], bigint>("registrationRowFee", {
    load: () => reads.rowFee(),
    retry: BACKOFF,
  })()
  const registrationSchedule = query<[], RegistrationSchedule | null>("registrationSchedule", {
    load: async () => {
      const read = await reads.schedule()
      reportShortAsk(rules, read)
      return read.fee < REGISTRATION_SWEEP_FEE ? null : read
    },
    retry: BACKOFF,
  })()
  return { registrationRowFee, registrationSchedule }
}

/** Reads a failed price again now, ahead of its backoff. */
export function retryPricing(pricing: RegistrationPricing): void {
  for (const r of [pricing.registrationRowFee, pricing.registrationSchedule])
    if (r.get().status === "failed") r.refresh()
}
