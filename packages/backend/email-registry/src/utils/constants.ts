import {
  Network,
  AZTEC_NODE_URL as CORE_AZTEC_NODE_URL,
  EMAIL_REGISTRY_URL,
  SERVICE_PORTS,
  TESTNET_NODE_URL,
} from "@obsidion/core/constants"

// Network toggle: Network.SANDBOX or Network.TESTNET (default: sandbox)
export const NETWORK = process.env.NETWORK ?? Network.SANDBOX

// Node URL
export const AZTEC_NODE_URL =
  process.env.AZTEC_NODE_URL ??
  (NETWORK === Network.TESTNET ? TESTNET_NODE_URL : CORE_AZTEC_NODE_URL)

// Backend URL (self-reference for paylink emails, etc.)
export const BACKEND_URL =
  process.env.BACKEND_URL ??
  (NETWORK === Network.TESTNET
    ? EMAIL_REGISTRY_URL
    : `http://localhost:${SERVICE_PORTS.emailRegistry}/email`)

// Contract class IDs (for validation)
export const EXPECTED_ESCROW_CLASS_ID =
  "0x0cbec43b1bf18df6ce7e1985d9fae3495b417df265a6920fca6b9b86a513eb67"
export const EXPECTED_ESCROW_ZK_CLASS_ID =
  "0x2c252d80a411b1bed2fb8793c27d44aa7a00d499a13e9cd0446e495a86cfd01c"
export const EXPECTED_TOKEN_CLASS_ID =
  "0x0c718fe64a1ca57913f24656794e2fd3f9c0c70c513cb7dc861f64c52ced2b67"

// Security Configuration
export const RATE_LIMIT_WINDOW = 15 * 60 * 1000 // 15 minutes
export const RATE_LIMIT_MAX_REQUESTS = 10 // Max requests per window per IP
export const MAX_EMAIL_LENGTH = 254 // RFC 5321 limit
export const MAX_PAYLINK_LENGTH = 500 // Reasonable URL length limit
export const MAX_TX_HASH_LENGTH = 66 // 0x + 64 hex characters
export const AZTEC_ADDRESS_LENGTH = 66 // 0x + 64 hex characters for Aztec addresses
export const ALLOWED_PAYLINK_DOMAINS = [
  "localhost",
  "127.0.0.1",
  "obsidion.xyz",
  "app.obsidion.xyz",
  "staging.obsidion.xyz",
]
