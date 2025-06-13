export const AZTEC_NODE_URL = "http://localhost:8080"
//TODO: include the real node address

//TODO: Make these env variables
export const EXPECTED_ESCROW_CLASS_ID =
  "0x0ddf1c242bff5569ca9b18f6614a72695f4dae166cda4ad9b61b64af8b80ff28"
export const EXPECTED_TOKEN_CLASS_ID =
  "0x1d7e0214484f375fd04f15478f20c9274d7ac7d9c3e6ce4efa690743e31cf258"
//TODO: make this dynamic so we do not have to update everytime

export const NETWORK_ID = "sandbox" // TODO: make this configurable

// Security Configuration
export const RATE_LIMIT_WINDOW = 15 * 60 * 1000 // 15 minutes
export const RATE_LIMIT_MAX_REQUESTS = 10 // Max requests per window per IP
export const MAX_EMAIL_LENGTH = 254 // RFC 5321 limit
export const MAX_PAYLINK_LENGTH = 2048 // Reasonable URL length limit
export const MAX_TX_HASH_LENGTH = 66 // 0x + 64 hex characters
export const AZTEC_ADDRESS_LENGTH = 66 // 0x + 64 hex characters for Aztec addresses
export const ALLOWED_PAYLINK_DOMAINS = [
  "localhost",
  "127.0.0.1",
  "obsidion.xyz",
  "app.obsidion.xyz",
  "staging.obsidion.xyz",
]
