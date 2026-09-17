/** Vite inputs shared by the local Playwright server and the single-build CI runner. */
export const e2eBuildEnv = {
  VITE_CONFIG_PROFILE_URL: "http://localhost:8083/profiles/sandbox.json",
  VITE_CONFIG_EXPECTED_PROFILE_ID: "sandbox",
  VITE_METRICS_ENVIRONMENT: "staging",
  VITE_ZKMONEY_API_URL: "http://analytics.e2e.invalid",
  VITE_E2E_VIRTUAL_AUTHENTICATORS: "true",
  VITE_E2E_EMAIL_CLAIM_WINDOW_SECONDS: "1200",
  VITE_E2E_PAYLINK_GRACE_SECONDS: "600",
  ACCOUNT_SERVICE_TARGET: process.env.ACCOUNT_SERVICE_TARGET ?? "http://localhost:5060",
}
