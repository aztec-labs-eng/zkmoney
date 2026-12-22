export const e2eBuildEnv = {
  VITE_CONFIG_PROFILE_URL: "http://localhost:8083/profiles/sandbox.json",
  VITE_CONFIG_EXPECTED_PROFILE_ID: "sandbox",
  VITE_METRICS_ENVIRONMENT: "staging",
  VITE_ZKMONEY_API_URL: "http://analytics.e2e.invalid",
  VITE_ETHEREUM_MAINNET_RPC_URL: "http://etherfi-mainnet.e2e.invalid",
  VITE_OPTIMISM_RPC_URL: "http://etherfi-optimism.e2e.invalid",
  VITE_E2E_VIRTUAL_AUTHENTICATORS: "true",
  VITE_E2E_WALLET_HOOK: "true",
  VITE_E2E_PAYLINK_GRACE_SECONDS: "600",
  VITE_DESKTOP_BUILD: "true",
  VITE_PROVE_TX_PERF_LOGS: "true",
  ACCOUNT_SERVICE_TARGET: process.env.ACCOUNT_SERVICE_TARGET ?? "http://localhost:5060",
}
