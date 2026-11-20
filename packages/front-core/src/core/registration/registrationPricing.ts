/** The sweep fee and the deployment's schedule: one read per session, made once something asks. */
import type { RegistrationSchedule } from "@obsidion/core/types"
import { OxideSipaIntent, readDepositFee } from "@obsidion/sdk"
import type { PublicClient } from "viem"
import type { QueryEntry, QueryFactory } from "../../engine/runtime/query"
import { deploymentSipaRoute } from "../../oxide/sipaRoute"
import { readRegistrationSchedule, type SchedulePage } from "./registrationTerms"

const BACKOFF = { baseMs: 2_000, maxMs: 30_000 }

export interface PricingReads {
  /** The relayer's cut on a registration sweep: what a free tag still costs. */
  sweepFee(): Promise<bigint>
  schedule(): Promise<RegistrationSchedule>
}

export const chainPricing = (
  page: () => SchedulePage,
  client: () => PublicClient,
): PricingReads => ({
  sweepFee: async () =>
    readDepositFee(
      client(),
      deploymentSipaRoute(await page().chain.oxideTuple.read(), OxideSipaIntent.Registration),
    ),
  schedule: () => readRegistrationSchedule(page(), client()),
})

export interface RegistrationPricing {
  sweepFee: QueryEntry<bigint>
  /** Null where the deployment takes no registration by deposit: it prices zero, or its fee is
   *  under the sweep fee, so no balance at the address would fund the sweep. */
  registrationSchedule: QueryEntry<RegistrationSchedule | null>
}

/** The reads as queries; each schedule they read goes to `report`. */
export function registrationPricing(
  query: QueryFactory,
  reads: PricingReads,
  report: (schedule: RegistrationSchedule) => void,
): RegistrationPricing {
  const sweepFee = query<[], bigint>("sweepFee", { load: () => reads.sweepFee(), retry: BACKOFF })()
  const registrationSchedule = query<[], RegistrationSchedule | null>("registrationSchedule", {
    load: async (signal) => {
      const [read, fee] = await Promise.all([reads.schedule(), sweepFee.read(signal)])
      report(read)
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
