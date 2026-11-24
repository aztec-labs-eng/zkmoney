import {
  Network,
  AZTEC_NODE_URL as CORE_AZTEC_NODE_URL,
  TESTNET_V6_NODE_URL,
} from "@obsidion/core/constants"

// Network toggle: Network.SANDBOX, Network.TESTNET, or Network.MAINNET (default: sandbox)
export const NETWORK = process.env.NETWORK ?? Network.SANDBOX

// Node URL. The generic AZTEC_NODE_URL env wins for any network; otherwise it is
// per-network. Mainnet has no bundled node URL, so it MUST be given one via
// AZTEC_NODE_URL_MAINNET (or AZTEC_NODE_URL) — a mainnet process must never fall
// back to the localhost node the way sandbox does.
//
// Resolved on call, not at import: a mainnet caller that gets its node URL from a config
// profile must be able to import NETWORK without this throwing first.
export function resolveAztecNodeUrl(): string {
  if (process.env.AZTEC_NODE_URL) return process.env.AZTEC_NODE_URL
  if (NETWORK === Network.TESTNET) return TESTNET_V6_NODE_URL
  if (NETWORK === Network.MAINNET) {
    const mainnetNodeUrl = process.env.AZTEC_NODE_URL_MAINNET
    if (!mainnetNodeUrl) {
      throw new Error(
        "oidc-jwk-cron: NETWORK=mainnet requires AZTEC_NODE_URL_MAINNET (or AZTEC_NODE_URL). " +
          "A mainnet process must not fall back to the localhost node.",
      )
    }
    return mainnetNodeUrl
  }
  return CORE_AZTEC_NODE_URL
}
