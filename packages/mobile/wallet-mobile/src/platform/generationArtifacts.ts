/**
 * Generation seam for ContractService's hardcoded artifacts (same selector
 * family as appAttestCircuit / zkJwtCircuit): on a v4-canonical device the
 * on-chain classes are the v4 compilation, so registration must use the
 * vendored v4 artifacts, not this branch's.
 *
 * Only the contracts ContractService registers itself (initFPC's FPCs) are
 * mapped; other contracts reach PXE through v4-origin services that carry
 * their own artifacts. Extend the map when another hardcoded lookup trips.
 */
import { canonicalGenerationStack } from "@obsidion/front-core"
import { DEFAULT_CONTRACTS } from "@obsidion/core/constants"
import type { ContractName } from "@obsidion/core/types"
import ObsidionFPCV4 from "../../../generations/v4/contracts/src/artifacts/target/obsidion_fpc/obsidion_fpc-ObsidionFPC.json"
import SponsorFPCV4 from "../../../generations/v4/contracts/src/artifacts/target/sponsor_fpc/sponsor_fpc-SponsorFPC.json"

const V4_ARTIFACTS: Partial<Record<ContractName, unknown>> = {
  [DEFAULT_CONTRACTS.obsidionFPC]: ObsidionFPCV4,
  [DEFAULT_CONTRACTS.sponsorFPC]: SponsorFPCV4,
}

export function resolveGenerationArtifact(contract: ContractName): unknown | null {
  if (canonicalGenerationStack() !== "v4") return null
  return V4_ARTIFACTS[contract] ?? null
}
