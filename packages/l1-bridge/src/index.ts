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

// Byte conversion utilities
export { bigIntToBytes, bigIntToBytes32 } from "./utils.js"

// Contract ABIs
export { TEEPortalAbi } from "./contracts/index.js"

// Deployment utilities — local/test harness only: token + portal are
// oxide-owned on shared networks, and the retired CREATE2 stealth factory
// was the last obsidion-owned L1 contract, so there is no production L1
// deploy surface anymore.
export {
  deployBridgeContracts,
  deployBridgeContractsWithRealNitro,
  initializePortal,
  mintTestTokens,
  transferTestTokens,
  loadArtifact,
  MOCK_TOKEN_DECIMALS,
  type DeploymentResult,
} from "./deploy.js"

// Vendored test-only attestation utilities (oxide@bd42c7c, formerly the
// un-exported @oxide/end-to-end-oxide package). Consumed by deploy.ts here and
// by the SDK sandbox harness's registerTeeSigner via @obsidion/l1-bridge.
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
