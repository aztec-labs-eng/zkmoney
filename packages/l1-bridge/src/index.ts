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
  computeStealthTag,
  computeStealthRecipientHash,
  CONSTANT_SECRET_HASH,
  CONSTANT_SECRET,
} from "./hash.js"

// Sweep Manager (CREATE2 stealth flow)
export { SweepManager, type SweepManagerConfig, type StealthSweepResult } from "./SweepManager.js"

// Stealth key derivation and ECDH
export {
  deriveStealthKeys,
  deriveRefundBaseKeys,
  generateStealthDeposit,
  identifyDeposit,
  recoverSharedSecret,
  extractViewingKeyNode,
  generateDeterministicEphemeralKey,
  generateDeterministicRefundAddress,
  deriveRefundPrivateKey,
  scanStealthDeposits,
  STEALTH_PURPOSE,
  type StealthKeys,
  type RefundBaseKeys,
  type StealthDepositParams,
  type ScannedStealthDeposit,
} from "./stealth.js"

// Byte conversion utilities
export { bigIntToBytes, bigIntToBytes32 } from "./utils.js"

// CREATE2 address computation
export { computeSalt, computeDepositAddress, loadStealthDepositBytecode } from "./create2.js"

// Canonical full-chain stealth deposit derivation (shared by gateway + client)
export {
  deriveStealthDepositAddress,
  type StealthDepositDerivationInput,
  type StealthDepositDerivation,
} from "./deriveStealthDepositAddress.js"

// Contract ABIs
export {
  BridgePolicyAbi,
  TEEPortalAbi,
  StealthDepositFactoryAbi,
  StealthDepositAbi,
  StealthDepositBytecode,
  ObsidionStealthResolverAbi,
} from "./contracts/index.js"

// Deployment utilities. deployStealthDepositFactory is the PRODUCTION deploy
// surface (the only obsidion-owned L1 contract); the full-stack helpers are
// local/test harness only — token + portal are oxide-owned on shared networks.
export {
  deployStealthDepositFactory,
  deployBridgeContracts,
  deployBridgeContractsWithRealNitro,
  initializePortal,
  mintTestTokens,
  loadArtifact,
  MOCK_TOKEN_DECIMALS,
  type DeploymentResult,
} from "./deploy.js"

// Vendored test-only attestation utilities (oxide@bd42c7c, formerly the
// un-exported @oxide/end-to-end-oxide package). Consumed by deploy.ts here and
// by bridge-relayer's registerTeeSigner via @obsidion/l1-bridge.
export {
  generateTestAttestation,
  generateTestCertChain,
  signCoseAttestation,
  LOCAL_DEV_PCR0,
  type TestAttestationFixture,
  type RootArgs,
  type TestCertChain,
} from "./testAttestation/gen_test_attestation.js"
export {
  deployTestCertManager,
  type TestCertManagerRootArgs,
} from "./testAttestation/deploy_test_cert_manager.js"
