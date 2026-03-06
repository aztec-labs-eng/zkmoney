// Re-export all public APIs

// Constants
export { DOMAIN_MAGIC, DOMAIN_MAGIC_HEX, L1_DERIVATION_PATH_PREFIX } from "./constants.js"

// Derivation utilities
export {
  deriveMnemonicFromSecretKey,
  deriveL1PrivateKey,
  deriveL1Address,
  deriveL1Accounts,
} from "./derivation.js"

// Hash utilities
export {
  computeRecipientHash,
  computeClaimContentHash,
  computeStealthTag,
  computeStealthRecipientHash,
  CONSTANT_SECRET_HASH,
  CONSTANT_SECRET,
} from "./hash.js"

// Authorization utilities
export {
  signEIP7702Authorization,
  signInitParams,
  createDepositEOASignatures,
  type DepositEOASetupParams,
} from "./authorization.js"

// Bridge Manager (EIP-7702 flow)
export {
  BridgeManager,
  type BridgeManagerConfig,
  type SetupResult,
  type SetupSignatures,
  type SweepResult,
} from "./BridgeManager.js"

// Sweep Manager (CREATE2 stealth flow)
export {
  SweepManager,
  type SweepManagerConfig,
  type StealthSweepResult,
} from "./SweepManager.js"

// Stealth key derivation and ECDH
export {
  deriveStealthKeys,
  generateStealthDeposit,
  identifyDeposit,
  recoverSharedSecret,
  extractViewingKeyNode,
  generateDeterministicEphemeralKey,
  generateDeterministicRefundAddress,
  scanStealthDeposits,
  STEALTH_PURPOSE,
  type StealthKeys,
  type StealthDepositParams,
  type ScannedStealthDeposit,
} from "./stealth.js"

// CREATE2 address computation
export {
  computeSalt,
  computeDepositAddress,
  loadStealthDepositBytecode,
} from "./create2.js"

// Contract ABIs
export {
  BridgePolicyAbi,
  ObsidionTokenPortalAbi,
  StealthDepositFactoryAbi,
  StealthDepositAbi,
  ObsidionStealthResolverAbi,
} from "./contracts/index.js"

// Deployment utilities
export {
  deployBridgeContracts,
  initializePortal,
  mintTestTokens,
  loadArtifact,
  type DeploymentResult,
} from "./deploy.js"
