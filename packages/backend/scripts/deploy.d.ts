/**
 * CLI wrapper for the unified deployment script.
 *
 * Usage:
 *   pnpm run:deploy -n sandbox --version 0.6.0
 *   pnpm run:deploy -n testnet --version 0.6.0 --includes emailRegistry
 *   pnpm run:deploy -n sandbox --version 0.6.0 --tokens USDC
 *   pnpm run:deploy -n sandbox --version 0.6.0 --excludes USDC,DAI,WETH
 *
 * Options:
 *   -n, --network         Target network: sandbox, testnet, mainnet (default: sandbox)
 *   --version             Contract version (required)
 *   --includes            Comma-separated list of contracts to deploy (default: all)
 *   --excludes            Comma-separated list of contracts to skip
 *   --force               Force redeploy even if contract exists
 *   --deployTokens        Deploy all local test tokens (bridge + USDC)
 *   --tokens              Comma-separated tokens to deploy (e.g., USDC,DAI)
 *   --nodeUrl             Aztec node URL (default: http://localhost:8080)
 *   --l1RpcUrl            L1 RPC URL for fee bridging
 *   --l1ChainId           L1 chain ID (default: 31337 for sandbox)
 *   --adminSecretKey      Admin account secret key (hex)
 *   --operatorPrivateKey  Operator key for ObsidionFPC
 *   --portalAddress       L1 ObsidionTokenPortal address for bridge (default: EthAddress.ZERO)
 *   --registryPath        Path to deployed-contracts.json
 *   --sponsoredFpcAddress Override sponsored FPC address
 *   --recompilePaylinks   Recompile paylink contracts offline (no on-chain txs)
 *   -h, --help            Show help
 *
 * Environment Variables:
 *   ADMIN_SECRET_KEY      Secret key for admin account (will generate new if not set)
 *   GOOGLE_CLIENT_ID      Google OAuth client ID for email registry
 *   BACKEND_URL           Backend URL for email registry
 *   L1_MNEMONIC           L1 wallet mnemonic for fee bridging
 *
 * Examples:
 *   # Full sandbox deployment
 *   pnpm run:deploy -n sandbox --version 0.6.0
 *
 *   # Deploy only email registry on testnet
 *   pnpm run:deploy -n testnet --version 0.6.0 --includes emailRegistry
 *
 *   # Deploy only USDC token
 *   pnpm run:deploy -n sandbox --version 0.6.0 --tokens USDC
 *
 *   # Force redeploy specific contracts
 *   pnpm run:deploy -n sandbox --version 0.6.0 --includes sponsorFPC --force
 */
export {};
//# sourceMappingURL=deploy.d.ts.map