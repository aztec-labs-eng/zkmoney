/**
 * The Vite inputs the e2e build is baked with, shared by the local Playwright web server and the
 * shared-stack runner that builds once for every suite.
 *
 * `VITE_ZKMONEY_API_URL` is a fake ingest origin so onboarding/consent.spec.ts can observe
 * fireEvent's POSTs by route interception; nothing listens on it, so a stray send fails silently.
 *
 * Production links have no paylink grace and are claimable at once. The e2e build sets one on
 * purpose, so paylink.spec.ts can see a link's countdown: each mined block moves the chain clock a
 * 72s slot and the PXE reads a note only once the tip is two blocks past it, so a short grace is
 * gone before the spec gets there. paylink.spec.ts mirrors the number.
 *
 * The virtual-authenticator flag admits Chromium's fixed provider id on top of the measured set;
 * the preflight spec exercises the hybrid hint on its own.
 *
 * The desktop flag adds the launcher's settings page (desktop/settingsPage.spec.ts). Everything else
 * it gates needs the launcher's bridge, which no spec injects.
 *
 * The backup passkey flags put every sign-up past the passkey-ready card (onboard() continues on
 * it) and open the Settings backup flow, so the specs run the wallet those flags ship.
 *
 * The prove-tx perf flag prints each transaction's `[Perf][ProveTx]` line, which the specs forward
 * to the run log beside the ticket prover's laps.
 */
export const e2eBuildEnv = {
  VITE_CONFIG_PROFILE_URL: "http://localhost:8083/profiles/sandbox.json",
  VITE_CONFIG_EXPECTED_PROFILE_ID: "sandbox",
  VITE_METRICS_ENVIRONMENT: "staging",
  VITE_ZKMONEY_API_URL: "http://analytics.e2e.invalid",
  // The ether.fi address check's RPCs, answered by web-wallet/e2e/support/outside.ts instead of public nodes.
  VITE_ETHEREUM_MAINNET_RPC_URL: "http://etherfi-mainnet.e2e.invalid",
  VITE_OPTIMISM_RPC_URL: "http://etherfi-optimism.e2e.invalid",
  VITE_E2E_VIRTUAL_AUTHENTICATORS: "true",
  VITE_E2E_WALLET_HOOK: "true",
  VITE_E2E_PAYLINK_GRACE_SECONDS: "600",
  VITE_DESKTOP_BUILD: "true",
  VITE_PROVE_TX_PERF_LOGS: "true",
  VITE_BACKUP_PASSKEY_SIGNUP: "true",
  VITE_BACKUP_PASSKEY_SETTINGS: "true",
  // The sandbox launcher pins account-service to 5060; the proxy default is 8060.
  ACCOUNT_SERVICE_TARGET: process.env.ACCOUNT_SERVICE_TARGET ?? "http://localhost:5060",
}
