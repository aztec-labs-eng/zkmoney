import type { FundStep } from "@aztec-labs/aztec/deploy"
import { CLAIM_FPC_FUNDING, type Network } from "@obsidion/core/constants"

export function claimFpcFundingStep(
  network: Network,
  inputs: Omit<FundStep, "kind" | "threshold" | "amount">,
): FundStep {
  return {
    kind: "fund",
    threshold: CLAIM_FPC_FUNDING[network].bridgeBelow,
    amount: CLAIM_FPC_FUNDING[network].initial,
    ...inputs,
  }
}
