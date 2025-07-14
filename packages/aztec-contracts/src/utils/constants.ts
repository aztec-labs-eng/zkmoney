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

// TODO: figure out a way to make this index so that users can create multiple accs with the same secret key and auth module
export const ACCOUNT_ADDRESS_SALT = 1 // shouldn't be zero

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
export const ARTIFACT_REGISTRY_URL = "https://registry.obsidion.xyz/download-artifacts"

export const TESTNET_NODE_URL = "https://aztec-alpha-testnet-fullnode.zkv.xyz"
