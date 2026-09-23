/**
 * The Vite inputs the e2e build is baked with, shared by the local Playwright web server and the
 * shared-stack runner that builds once for every suite.
 *
 * `VITE_ZKMONEY_API_URL` is a fake ingest origin so onboarding/consent.spec.ts can observe
 * fireEvent's POSTs by route interception; nothing listens on it, so a stray send fails silently.
 *
 * The EMAIL claim window is short enough that paylink.spec.ts can wait out expiry and exercise the
 * creator's post-expiry reclaim (direct links keep the real window — their claim leg must not race
 * it). The grace is longer than production's 100s on purpose: each mined block moves the chain
 * clock a 72s slot, the PXE reads a note only once the tip is two blocks past it, and the cancel
 * needs one more block to land, so a 100s grace is gone before Cancel can be offered. It stays
 * strictly below the email window, which creation otherwise rejects. paylink.spec.ts mirrors both
 * numbers.
 *
 * The virtual-authenticator flag admits Chromium's fixed provider id on top of the measured set;
 * the preflight spec exercises the hybrid hint on its own.
 */
export const e2eBuildEnv = {
  VITE_CONFIG_PROFILE_URL: "http://localhost:8083/profiles/sandbox.json",
  VITE_CONFIG_EXPECTED_PROFILE_ID: "sandbox",
  VITE_METRICS_ENVIRONMENT: "staging",
  VITE_ZKMONEY_API_URL: "http://analytics.e2e.invalid",
  VITE_E2E_VIRTUAL_AUTHENTICATORS: "true",
  // The suite still exercises email-locked links; the product build ships them off.
  VITE_EMAIL_LOCKED_LINKS: "true",
  VITE_E2E_EMAIL_CLAIM_WINDOW_SECONDS: "1200",
  VITE_E2E_PAYLINK_GRACE_SECONDS: "600",
  // The sandbox launcher pins account-service to 5060; the proxy default is 8060.
  ACCOUNT_SERVICE_TARGET: process.env.ACCOUNT_SERVICE_TARGET ?? "http://localhost:5060",
}
