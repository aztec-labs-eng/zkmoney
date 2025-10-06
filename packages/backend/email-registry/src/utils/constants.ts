export const AZTEC_NODE_URL = process.env.NODE_URL ?? "https://aztec-testnet-fullnode.zkv.xyz" //"http://localhost:8080"

//TODO: Make these env variables
export const EXPECTED_ESCROW_CLASS_ID =
  "0x0ae56f1578193307b1254f2da590fbc0070015e1260a48d713e7697ba4f44c75"
export const EXPECTED_TOKEN_CLASS_ID =
  "0x1d55895837b220a20271bba6e7f07d0edc293ecb45a1daf029d932c256cb27a9"
//TODO: make this dynamic so we do not have to update everytime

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
