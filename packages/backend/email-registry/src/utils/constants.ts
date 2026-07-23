import {
  Network,
  AZTEC_NODE_URL as CORE_AZTEC_NODE_URL,
  TESTNET_NODE_URL,
  EXPECTED_PAYLINK_CLASS_IDS,
  EXPECTED_TOKEN_CLASS_ID as CORE_EXPECTED_TOKEN_CLASS_ID,
} from "@obsidion/core/constants"

// Module-load fail-fast: an undefined class id imported from the auto-gen
// section means the deploy regenerator was never run on this checkout.
// Better to crash here than to let downstream identity comparisons silently
// pass `undefined === undefined` or always-fail against a real class id.
function requireClassId(name: string, value: string | undefined): string {
  if (!value) {
    throw new Error(
      `email-registry: ${name} is missing from @obsidion/core/constants ` +
        `auto-gen section. Run \`pnpm tsx packages/backend/scripts/deploy.ts ` +
        `--network <net> --version <v> --recompilePaylinks\` to regenerate.`,
    )
  }
  return value
}

// Network toggle: Network.SANDBOX, Network.TESTNET, or Network.MAINNET (default: sandbox)
export const NETWORK = process.env.NETWORK ?? Network.SANDBOX

// Node URL. The generic AZTEC_NODE_URL env wins for any network; otherwise it is
// per-network. Mainnet has no bundled node URL, so it MUST be given one via
// AZTEC_NODE_URL_MAINNET (or AZTEC_NODE_URL) — a mainnet process must never fall
// back to the localhost node the way sandbox does.
function resolveAztecNodeUrl(): string {
  if (process.env.AZTEC_NODE_URL) return process.env.AZTEC_NODE_URL
  if (NETWORK === Network.TESTNET) return TESTNET_NODE_URL
  if (NETWORK === Network.MAINNET) {
    const mainnetNodeUrl = process.env.AZTEC_NODE_URL_MAINNET
    if (!mainnetNodeUrl) {
      throw new Error(
        "email-registry: NETWORK=mainnet requires AZTEC_NODE_URL_MAINNET (or AZTEC_NODE_URL). " +
          "A mainnet process must not fall back to the localhost node.",
      )
    }
    return mainnetNodeUrl
  }
  return CORE_AZTEC_NODE_URL
}
export const AZTEC_NODE_URL = resolveAztecNodeUrl()

// Contract class IDs (for validation). Sourced from the @obsidion/core/constants
// auto-gen section so deploy.ts is the sole writer.
export const EXPECTED_ESCROW_CLASS_ID = requireClassId(
  "EXPECTED_PAYLINK_CLASS_IDS.paylinkEmail",
  EXPECTED_PAYLINK_CLASS_IDS.paylinkEmail,
)
export const EXPECTED_TOKEN_CLASS_ID = requireClassId(
  "EXPECTED_TOKEN_CLASS_ID",
  CORE_EXPECTED_TOKEN_CLASS_ID,
)

// Security Configuration
export const RATE_LIMIT_WINDOW = 15 * 60 * 1000 // 15 minutes
export const RATE_LIMIT_MAX_REQUESTS = 10 // Max requests per window per IP
export const MAX_EMAIL_LENGTH = 254 // RFC 5321 limit
export const MAX_PAYLINK_LENGTH = 500 // Reasonable URL length limit
export const MAX_TX_HASH_LENGTH = 66 // 0x + 64 hex characters
export const AZTEC_ADDRESS_LENGTH = 66 // 0x + 64 hex characters for Aztec addresses
// Paylink domain allowlist; env (comma-separated) overrides these sandbox/local defaults.
const DEFAULT_ALLOWED_PAYLINK_DOMAINS = [
  "localhost",
  "127.0.0.1",
  "obsidion.xyz",
  "app.obsidion.xyz",
  "staging.obsidion.xyz",
  "dev.zk.money",
  "paylink.zk.money",
  "paylink.test.zk.money",
  "paylink.staging.zk.money",
]

export const ALLOWED_PAYLINK_DOMAINS = (
  process.env.ALLOWED_PAYLINK_DOMAINS
    ? process.env.ALLOWED_PAYLINK_DOMAINS.split(",").map((s) => s.trim()).filter(Boolean)
    : DEFAULT_ALLOWED_PAYLINK_DOMAINS
)
