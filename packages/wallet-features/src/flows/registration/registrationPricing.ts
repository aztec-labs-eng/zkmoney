/** The sweep fee and the deployment's schedule: one read per session, made once something asks. */
import type { RegistrationSchedule } from "@obsidion/core/types"
import type { PricingReads, QueryEntry, QueryFactory } from "@obsidion/front-core/headless"
import { reportShortAsk, type AskRules } from "../../registration/registrationAsk"

const BACKOFF = { baseMs: 2_000, maxMs: 30_000 }

export interface RegistrationPricing {
  sweepFee: QueryEntry<bigint>
  /** Null where the deployment takes no registration by deposit: it prices zero, or its fee is
   *  under the sweep fee, so no balance at the address would fund the sweep. */
  registrationSchedule: QueryEntry<RegistrationSchedule | null>
}

/** The session's pricing queries; a schedule read under `rules`' standard ask is reported. */
export function registrationPricing(
  query: QueryFactory,
  reads: PricingReads,
  rules: AskRules,
): RegistrationPricing {
  const sweepFee = query<[], bigint>("sweepFee", { load: () => reads.sweepFee(), retry: BACKOFF })()
  const registrationSchedule = query<[], RegistrationSchedule | null>("registrationSchedule", {
    load: async (signal) => {
      const [read, fee] = await Promise.all([reads.schedule(), sweepFee.read(signal)])
      reportShortAsk(rules, read)
      return (read.min === 0n && read.fee === 0n) || read.fee < fee ? null : read
    },
    retry: BACKOFF,
  })()
  return { sweepFee, registrationSchedule }
}

/** Reads a failed price again now, ahead of its backoff. */
export function retryPricing(pricing: RegistrationPricing): void {
  for (const r of [pricing.sweepFee, pricing.registrationSchedule])
    if (r.get().status === "failed") r.refresh()
}
