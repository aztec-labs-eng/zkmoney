import { defineConfig, devices } from "@playwright/test"

// The hand-off bridge on its own: a page on one local origin frames `bridge.html` served from
// another, same-site origin, posts material into it, and a top-level page on the wallet origin
// reads it back. No sandbox, no wallet boot, no virtual authenticator. The "campaign" origin is
// never served: Playwright fulfils its one page from the spec, and the wallet build names it as
// the campaign so the frame accepts the post.
export const WALLET_PORT = Number(process.env.BRIDGE_WALLET_PORT ?? 5598)
export const CAMPAIGN_ORIGIN = `http://localhost:${Number(
  process.env.BRIDGE_CAMPAIGN_PORT ?? 5599,
)}`

export default defineConfig({
  testDir: "e2e/handoff-bridge",
  workers: 1,
  timeout: 120_000,
  expect: { timeout: 15_000 },
  reporter: [["list"]],
  projects: [
    {
      name: "chromium",
      use: {
        ...devices["Desktop Chrome"],
        // The campaign page is fulfilled by the spec, never fetched, so Chromium files it under a
        // public address space and its Local Network Access check refuses to let it frame a
        // loopback origin (ERR_BLOCKED_BY_LOCAL_NETWORK_ACCESS_CHECKS). Deployed, both pages are
        // public; the check has nothing to say there.
        launchOptions: { args: ["--disable-features=LocalNetworkAccessChecks"] },
      },
    },
    { name: "webkit", use: { ...devices["Desktop Safari"] } },
  ],
  use: { baseURL: `http://localhost:${WALLET_PORT}`, trace: "retain-on-failure" },
  webServer: {
    command: `pnpm build && pnpm preview --port ${WALLET_PORT} --strictPort`,
    env: {
      VITE_CAMPAIGN_URL: CAMPAIGN_ORIGIN,
      VITE_CONFIG_PROFILE_URL: "http://localhost:8083/profiles/sandbox.json",
      VITE_CONFIG_EXPECTED_PROFILE_ID: "sandbox",
    },
    port: WALLET_PORT,
    timeout: 420_000,
    reuseExistingServer: !!process.env.PW_REUSE_SERVER,
  },
})
