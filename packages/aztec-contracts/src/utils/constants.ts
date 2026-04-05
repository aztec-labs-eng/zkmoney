export const MAX_WITNESS_LEN = 500
export const MAX_INSTALL_KEYS_LEN = 500
export const CAPSULE_SLOT = 1234

// Keep in sync with contracts/authenticators/recovery/src/recovery_authwit.nr
export const MPK_JWT_CAPSULE_SLOT = 0x42f0dc5an // 1123986106 == keccak256("mpkJwtRecoveryCapsuleSlot")[0:4]
export const MAX_RECOVERY_WITNESS_LEN = 3
export const JWK_SERIALIZED_LEN = 1339
export const TESTNET_TIMEOUT = 300000
export const FEE_MULTIPLIER = 1
export const DEFAULT_DECIMALS = 18
export const USDC_DECIMALS = 6
export const FEE_JUICE_DECIMALS = 0

export const L1_CHAIN_ID = {
  LOCAL: 31337,
  SEPOLIA: 11155111,
  MAINNET: 1,
}

export const L1_RPC_URL = {
  LOCAL: "http://localhost:8545",
  SEPOLIA: "https://eth-sepolia.public.blastapi.io",
  MAINNET: "https://eth-mainnet.public.blastapi.io",
}

export const WALLET_URL = "https://app.obsidion.xyz"
export const ADDRESS_REGISTRY_URL =
  process.env.ADDRESS_REGISTRY_URL || "https://registry.obsidion.xyz/addresses"
export const ARTIFACT_REGISTRY_URL = "https://registry.obsidion.xyz/download-artifacts"
export const EMAIL_REGISTRY_URL =
  process.env.EMAIL_REGISTRY_URL || "https://registry.obsidion.xyz/email"
export const PAYLINK_STORAGE_URL =
  process.env.PAYLINK_STORAGE_URL || "https://registry.obsidion.xyz/paylink"
export const GOOGLE_CLIENT_ID =
  process.env.GOOGLE_CLIENT_ID || "1034085538051-hlu3dd6l0gguos52pjjkns2h0rjothqi.apps.googleusercontent.com"
export const TESTNET_NODE_URL = "https://rpc.testnet.aztec-labs.com"

export const AZTEC_NODE_URL = process.env.AZTEC_NODE_URL || "http://localhost:8080"
