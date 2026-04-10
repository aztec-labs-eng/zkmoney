import type { NetworkType } from "@obsidion/sdk"

// Network toggle: "sandbox" or "testnet" (default: sandbox)
export const NETWORK = (process.env.NETWORK ?? "sandbox") as NetworkType

// Node URL
export const AZTEC_NODE_URL =
  process.env.AZTEC_NODE_URL ??
  (NETWORK === "testnet" ? "https://rpc.testnet.aztec-labs.com" : "http://localhost:8080")

// Google Client ID
export const GOOGLE_CLIENT_ID =
  process.env.GOOGLE_CLIENT_ID ??
  (NETWORK === "testnet"
    ? "1034085538051-hlu3dd6l0gguos52pjjkns2h0rjothqi.apps.googleusercontent.com"
    : "608497417676-1jr8bn7tg7bjochd9glr9cmg1pj7ufq2.apps.googleusercontent.com")

// Backend URL (self-reference for paylink emails, etc.)
export const BACKEND_URL =
  process.env.BACKEND_URL ??
  (NETWORK === "testnet" ? "https://registry.obsidion.xyz/email" : "http://localhost:5010/email")

// Contract class IDs (for validation)
export const EXPECTED_ESCROW_CLASS_ID =
  "0x24a1bb4d986362d4ff7b3f801ae08a789a615603fd803ce929c5cdf0a1c9a375"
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
