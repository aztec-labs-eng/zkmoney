/**
 * The Vite inputs the e2e build is baked with, shared by the local Playwright web server and the
 * shared-stack runner that builds once for every suite.
 *
 * `VITE_ZKMONEY_API_URL` is a fake ingest origin so onboarding/consent.spec.ts can observe
 * fireEvent's POSTs by route interception; nothing listens on it, so a stray send fails silently.
 *
 * The paylink grace is longer than production's 100s on purpose: each mined block moves the chain
 * clock a 72s slot, the PXE reads a note only once the tip is two blocks past it, and the cancel
 * needs one more block to land, so a 100s grace is gone before Cancel can be offered. Every lane
 * mines, so the grace covers a pool's worth of blocks; the jump specs move the clock past it.
 *
 * The virtual-authenticator flag admits Chromium's fixed provider id on top of the measured set;
 * the preflight spec exercises the hybrid hint on its own.
 *
 * The desktop flag adds the launcher's settings page (desktop/settingsPage.spec.ts). Everything else
 * it gates needs the launcher's bridge, which no spec injects.
 *
 * The prove-tx perf flag prints each transaction's `[Perf][ProveTx]` line, which the specs forward
 * to the run log beside the ticket prover's laps.
 *
 * The Savings settle pass runs every 2s, the specs' block pace, so a claim refused for arriving
 * early is retried a block later instead of 30s later.
 */
export const E2E_PAYLINK_GRACE_SECONDS = 3600

export const e2eBuildEnv = {
  VITE_CONFIG_PROFILE_URL: "http://localhost:8083/profiles/sandbox.json",
  VITE_CONFIG_EXPECTED_PROFILE_ID: "sandbox",
  VITE_METRICS_ENVIRONMENT: "staging",
  VITE_ZKMONEY_API_URL: "http://analytics.e2e.invalid",
  VITE_E2E_VIRTUAL_AUTHENTICATORS: "true",
  VITE_E2E_WALLET_HOOK: "true",
  VITE_E2E_PAYLINK_GRACE_SECONDS: String(E2E_PAYLINK_GRACE_SECONDS),
  VITE_E2E_SAVINGS_SETTLE_MS: "2000",
  VITE_DESKTOP_BUILD: "true",
  VITE_PROVE_TX_PERF_LOGS: "true",
  // The sandbox launcher pins account-service to 5060; the proxy default is 8060.
  ACCOUNT_SERVICE_TARGET: process.env.ACCOUNT_SERVICE_TARGET ?? "http://localhost:5060",
}
