// `@obsidion/sdk/claim-fpc`: what a deployer needs to configure and address a ClaimFPC, with no wallet or PXE.

export type { ClaimFpcConfigJson } from "./feePaymentMethod/claimFpc/claimFpcConfig.js"
export {
  buildClaimFpcConfig,
  planClaimFpc,
  type ClaimFpcDeployment,
  type PlannedClaimFpc,
} from "./feePaymentMethod/claimFpc/claimFpcDeployConfig.js"
