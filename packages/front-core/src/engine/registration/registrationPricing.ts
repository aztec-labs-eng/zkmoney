/** The reads that price a registration: the sweep fee and the deployment's schedule, both on L1. */
import type { RegistrationSchedule } from "@obsidion/core/types"
import { OxideSipaIntent, readDepositFee } from "@obsidion/sdk"
import { deploymentSipaRoute } from "../../oxide/sipaRoute"
import type { RegistrationFacts } from "./registrationFacts"
import { readRegistrationSchedule } from "./registrationTerms"

export interface PricingReads {
  /** The relayer's cut on a registration sweep: what a free tag still costs. */
  sweepFee(): Promise<bigint>
  schedule(): Promise<RegistrationSchedule>
}

export const chainPricing = (page: () => RegistrationFacts): PricingReads => ({
  sweepFee: async () =>
    readDepositFee(
      page().chain.l1Client(),
      deploymentSipaRoute(await page().chain.oxideTuple.read(), OxideSipaIntent.Registration),
    ),
  schedule: () => readRegistrationSchedule(page()),
})
