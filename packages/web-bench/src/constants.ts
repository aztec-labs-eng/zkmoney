// Sandbox-only benchmarking app. All URLs hardcoded.
export const NODE_URL = "http://localhost:8080"
export const REGISTRY_URL = "http://localhost:8081/addresses"

// Throwaway recipient for private→private transfers. Any on-chain address works
// since transfer_private_to_private doesn't require the recipient to exist.
// Swap if you want a different target.
export const TRANSFER_RECIPIENT =
  "0x27ca251d6b6ee611f71ebe6c3143da7246843715f8e3b335fd98ee01d820cdb0"

export const TRANSFER_AMOUNT = "1" // 1 USDC
export const FAUCET_AMOUNT = "100" // 100 USDC

export const LS_ACCOUNT_KEY = "web-bench:account:v1"

export const PASSKEY_RP_NAME = "Obsidion Wallet Bench"
export const PASSKEY_USER_NAME = "obsidion-bench"
