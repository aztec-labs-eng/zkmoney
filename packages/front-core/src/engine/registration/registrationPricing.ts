import type { RegistrationSchedule } from "@obsidion/core/types"
import { OxideSipaIntent, readDepositFee } from "@obsidion/sdk"
import { deploymentSipaRoute } from "../../oxide/sipaRoute"
import type { RegistrationFacts } from "./registrationFacts"
import { readRegistrationSchedule } from "./registrationTerms"

export interface PricingReads {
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
