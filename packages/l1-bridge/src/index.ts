// Re-export all public APIs

// Constants
export {
  DOMAIN_MAGIC,
  DOMAIN_MAGIC_HEX,
  L1_DERIVATION_PATH_PREFIX,
  BALANCE_OF_ABI,
} from "./constants.js"

// Derivation utilities
export { deriveMnemonicFromSecretKey, deriveL1PrivateKey, deriveL1Address } from "./derivation.js"

// Hash utilities
export {
  computeRecipientHash,
  computeClaimContentHash,
  CONSTANT_SECRET_HASH,
  CONSTANT_SECRET,
} from "./hash.js"

// Sweep Manager (CREATE2 stealth flow)
export {
  SweepManager,
  NothingToSweepError,
  type SweepManagerConfig,
  type StealthSweepResult,
} from "./SweepManager.js"

// Stealth key derivation and ECDH
export {
  deriveResolverKeys,
  deriveBaseRecoveryKeys,
  generateStealthDeposit,
  identifyDeposit,
  recoverSalt,
  extractResolverKeyNode,
  generateDeterministicEphemeralKey,
  generateDeterministicRecoveryAddress,
  deriveRecoveryPrivateKey,
  scanStealthDeposits,
  STEALTH_PURPOSE,
  RECOVER_ETH_ASSET,
  recoverTypedDataHash,
  signRecover,
  signDigest,
  type ResolverKeys,
  type BaseRecoveryKeys,
  type StealthDepositParams,
  type ScannedStealthDeposit,
  type RecoverSigParams,
} from "./stealth.js"

// Byte conversion utilities
export { bigIntToBytes, bigIntToBytes32 } from "./utils.js"

// CREATE2 address computation
export { computeSalt, computeDepositAddress, loadStealthDepositBytecode } from "./create2.js"

// Contract ABIs
export {
  BridgePolicyAbi,
  TEEPortalAbi,
  StealthDepositFactoryAbi,
  StealthDepositAbi,
  ObsidionStealthResolverAbi,
} from "./contracts/index.js"

// Deployment utilities
export {
  deployBridgeContracts,
  deployBridgeContractsWithRealNitro,
  initializePortal,
  mintTestTokens,
  loadArtifact,
  MOCK_TOKEN_DECIMALS,
  type DeploymentResult,
} from "./deploy.js"
