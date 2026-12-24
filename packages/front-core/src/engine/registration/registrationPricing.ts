/** The L1 reads behind a registration's fee: the deployment's schedule and forwarding table row. */
import type { RegistrationSchedule } from "@obsidion/core/types"
import { OxideSipaIntent, readDepositFee } from "@obsidion/sdk"
import { deploymentSipaRoute } from "../../oxide/sipaRoute"
import type { RegistrationFacts } from "./registrationFacts"
import { readRegistrationSchedule } from "./registrationTerms"

export interface PricingReads {
  /** What the deployment's forwarding table row demands of the fee an address commits to. */
  rowFee(): Promise<bigint>
  schedule(): Promise<RegistrationSchedule>
}

export const chainPricing = (page: () => RegistrationFacts): PricingReads => ({
  rowFee: async () =>
    readDepositFee(
      page().chain.l1Client(),
      deploymentSipaRoute(await page().chain.oxideTuple.read(), OxideSipaIntent.Registration),
    ),
  schedule: () => readRegistrationSchedule(page()),
})
