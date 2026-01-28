// Re-export all public APIs

// Constants
export { DOMAIN_MAGIC, DOMAIN_MAGIC_HEX, L1_DERIVATION_PATH_PREFIX } from "./constants.js";

// Derivation utilities
export {
  deriveMnemonicFromSecretKey,
  deriveL1PrivateKey,
  deriveL1Address,
  deriveL1Accounts,
} from "./derivation.js";

// Hash utilities
export {
  sha256ToField,
  computeRecipientHash,
  computeClaimContentHash,
  CONSTANT_SECRET_HASH,
  CONSTANT_SECRET,
} from "./hash.js";

// Authorization utilities
export {
  signEIP7702Authorization,
  signInitParams,
  createDepositEOASignatures,
  type DepositEOASetupParams,
} from "./authorization.js";

// Bridge Manager
export {
  BridgeManager,
  type BridgeManagerConfig,
  type SetupResult,
  type SetupSignatures,
  type SweepResult,
} from "./BridgeManager.js";

// Contract ABIs
export { BridgePolicyAbi, ObsidionTokenPortalAbi } from "./contracts/index.js";

// Deployment utilities
export {
  deployBridgeContracts,
  initializePortal,
  mintTestTokens,
  loadArtifact,
  type DeploymentResult,
} from "./deploy.js";
