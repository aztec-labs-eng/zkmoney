export const MAX_OWNER_LEN = 5
export const MAX_WITNESS_LEN = 500
export const MAX_INSTALL_KEYS_LEN = 500
export const VALIDATE_SELECTOR = 0xdd0526f3
export const INSTALL_SELECTOR = 0x7b42afcc
export const UNINSTALL_SELECTOR = 0x0d638f30
export const SHARED_MUTABLE_DELAY = 10
export const INITIAL_DELAY_BLOCKS = 0
export const CAPSULE_SLOT = 1234
export const TESTNET_TIMEOUT = 300000
export const FEE_MULTIPLIER = 3
export const DEFAULT_DECIMALS = 18
export const USDC_DECIMALS = 6
export const FEE_JUICE_DECIMALS = 0

export const RETRY_TRANSACTION_WAIT_OPTIONS = {
  maxRetries: 10,
  delayMs: 1000,
  onError: (error: any) => console.log("Error waiting for transaction:", error),
  onRetry: (attempt: number) => console.log(`Retrying... Attempt ${attempt + 1}/10`),
}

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

export const ADDRESS_REGISTRY_URL = "https://registry.obsidion.xyz/addresses"
// export const ARTIFACT_REGISTRY_URL = "https://artifacts.obsidion.xyz/contracts"
export const ARTIFACT_REGISTRY_URL = "https://registry.obsidion.xyz/download-artifacts"

export const TESTNET_NODE_URL = "https://full-node.alpha-testnet.aztec.network"

//EMAIL Constants
export const JWT_NONCE_LEN = 64
export const JWT_HEADER_MAX_LEN = 256
export const JWT_PAYLOAD_JSON_MAX_LEN = 768
export const JWT_PAYLOAD_MAX_LEN = Math.ceil(JWT_PAYLOAD_JSON_MAX_LEN / 3) * 4
export const JWT_SUB_MAX_LEN = 64
export const JWT_AUD_MAX_LEN = 128
export const JWT_ISS_MAX_LEN = 32
export const EMAIL_LEN = 64
export const JWT_EXPIRATION_TIME = 60 * 60 // seconds
