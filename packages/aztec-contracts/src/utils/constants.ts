export const MAX_WITNESS_LEN = 500
export const MAX_INSTALL_KEYS_LEN = 500
export const CAPSULE_SLOT = 1234

// Keep in sync with contracts/authenticators/recovery/src/recovery_authwit.nr
export const MPK_JWT_CAPSULE_SLOT = 0x42f0dc5an // 1123986106 == keccak256("mpkJwtRecoveryCapsuleSlot")[0:4]
export const MAX_RECOVERY_WITNESS_LEN = 3
export const JWK_SERIALIZED_LEN = 2235
export const TESTNET_TIMEOUT = 300000
export const FEE_MULTIPLIER = 3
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
export const ADDRESS_REGISTRY_URL = "https://registry.obsidion.xyz/addresses"
export const ARTIFACT_REGISTRY_URL = "https://registry.obsidion.xyz/download-artifacts"
export const EMAIL_REGISTRY_URL = "https://registry.obsidion.xyz/email"
export const TESTNET_NODE_URL = "https://next.devnet.aztec-labs.com"

import dotenv from "dotenv"

dotenv.config()

export const AZTEC_NODE_URL = process.env.AZTEC_NODE_URL || "http://localhost:8080"
export const PXE_URL = process.env.PXE_URL || "http://localhost:8081"

// Mnemonic for the service's L1 wallet (for bridging fee juice)
export const SERVICE_MNEMONIC =
  process.env.SERVICE_MNEMONIC || "test test test test test test test test test test test junk"
export const SERVICE_HD_INDEX = parseInt(process.env.SERVICE_HD_INDEX || "0")

// Service's Aztec private key (for deploying FPCs and claiming)
export const SERVICE_AZTEC_PRIVATE_KEY = process.env.SERVICE_AZTEC_PRIVATE_KEY

// Network name (testnet, mainnet, local)
export const NETWORK = process.env.NETWORK || "local"
