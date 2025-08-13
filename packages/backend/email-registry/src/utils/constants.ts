// export const AZTEC_NODE_URL = process.env.NODE_URL ?? "https://aztec-alpha-testnet-fullnode.zkv.xyz" //"http://localhost:8080"
export const AZTEC_NODE_URL = "http://localhost:8080"

//TODO: Make these env variables
export const EXPECTED_ESCROW_CLASS_ID =
  "0x1ee65d2a23c1bf2d865c856bd7fe70d4122b27bea69160b2d815f18f5bbb3f4c"
export const EXPECTED_TOKEN_CLASS_ID =
  "0x0a8170ea2c5f7cfe77cff017e1ffb13d17fd8fb9d88e8446b41d997b73272148"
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
