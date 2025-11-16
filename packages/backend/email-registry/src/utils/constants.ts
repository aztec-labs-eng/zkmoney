// export const AZTEC_NODE_URL = process.env.NODE_URL ?? "https://aztec-testnet-fullnode.zkv.xyz" //"http://localhost:8080"
export const AZTEC_NODE_URL = "http://localhost:8080"

//TODO: Make these env variables
export const EXPECTED_ESCROW_CLASS_ID =
  "0x16aea78e152bd6c9be6f6238e3afd32c1131c6be56fc6cbef58f4b30057f902e"
export const EXPECTED_TOKEN_CLASS_ID =
  "0x0bac583dfea7a2f158eb513eecd9fbcdf54b73794dc99ec1a16e5b21557da6db"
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
