export var Network;
(function (Network) {
    Network["TESTNET"] = "testnet";
    Network["SANDBOX"] = "sandbox";
    Network["MAINNET"] = "mainnet";
})(Network || (Network = {}));
// Network toggle: Network.SANDBOX or Network.TESTNET (default: sandbox)
export const NETWORK = process.env.NETWORK ?? Network.SANDBOX;
// Node URL
export const AZTEC_NODE_URL = process.env.AZTEC_NODE_URL ??
    (NETWORK === Network.TESTNET ? "https://rpc.testnet.aztec-labs.com" : "http://localhost:8080");
// Backend URL (self-reference for paylink emails, etc.)
export const BACKEND_URL = process.env.BACKEND_URL ??
    (NETWORK === Network.TESTNET
        ? "https://registry.obsidion.xyz/email"
        : "http://localhost:5010/email");
// Contract class IDs (for validation)
export const EXPECTED_ESCROW_CLASS_ID = "0x2a43c6a511f446e6996ec3dfc7720d62f741885c348c8b686bd31b1e18ff83d3";
export const EXPECTED_ESCROW_ZK_CLASS_ID = "0x2c252d80a411b1bed2fb8793c27d44aa7a00d499a13e9cd0446e495a86cfd01c";
export const EXPECTED_TOKEN_CLASS_ID = "0x0c718fe64a1ca57913f24656794e2fd3f9c0c70c513cb7dc861f64c52ced2b67";
// Security Configuration
export const RATE_LIMIT_WINDOW = 15 * 60 * 1000; // 15 minutes
export const RATE_LIMIT_MAX_REQUESTS = 10; // Max requests per window per IP
export const MAX_EMAIL_LENGTH = 254; // RFC 5321 limit
export const MAX_PAYLINK_LENGTH = 500; // Reasonable URL length limit
export const MAX_TX_HASH_LENGTH = 66; // 0x + 64 hex characters
export const AZTEC_ADDRESS_LENGTH = 66; // 0x + 64 hex characters for Aztec addresses
export const ALLOWED_PAYLINK_DOMAINS = [
    "localhost",
    "127.0.0.1",
    "obsidion.xyz",
    "app.obsidion.xyz",
    "staging.obsidion.xyz",
];
//# sourceMappingURL=constants.js.map