import { defineConfig, devices } from "@playwright/test"

// E2e against the LOCAL SANDBOX stack (bring it up first: `pnpm sandbox:up`).
// Serves a production build via `vite preview` — the dev server's dep
// optimizer re-bundles mid-flow when WASM workers load and 404s the running
// page's lazy chunks (see vite.config.ts). Uses Playwright's own bundled
// Chromium (`playwright install`), so CI keeps browsers in ~/.cache/ms-playwright.
const PORT = Number(process.env.SMOKE_PORT ?? 5499)

// --disable-dev-shm-usage: WASM proving churns a large heap; the default
// /dev/shm is too small in headless/container runs and the tab crashes
// ("target closed") — route shared memory to /tmp instead.
const LAUNCH_ARGS = ["--disable-dev-shm-usage"]

export default defineConfig({
  testDir: "e2e",
  workers: 1,
  timeout: 600_000,
  expect: { timeout: 30_000 },
  reporter: [["list"]],
  use: {
    baseURL: `http://localhost:${PORT}`,
  },
  projects: [
    {
      name: "desktop",
      use: {
        ...devices["Desktop Chrome"],
        launchOptions: { args: LAUNCH_ARGS },
      },
      testIgnore: /\.mobile\.spec\.ts$/,
    },
    {
      // Mobile shell (drawer nav, no rail, QR scanner). Fake media flags feed the
      // scanner a synthetic camera without a permission prompt.
      name: "mobile",
      use: {
        ...devices["Pixel 7"],
        launchOptions: {
          args: [
            ...LAUNCH_ARGS,
            "--use-fake-ui-for-media-stream",
            "--use-fake-device-for-media-stream",
          ],
        },
      },
      testMatch: /\.mobile\.spec\.ts$/,
    },
  ],
  webServer: {
    command: `pnpm build && pnpm preview --port ${PORT} --strictPort`,
    // Fake ingest origin baked into the build so analytics.spec.ts can observe
    // fireEvent's POSTs via route interception. Nothing listens on it: specs
    // that never grant consent send nothing, and a stray send fails silently.
    // Short EMAIL claim window so paylink.spec.ts can wait out expiry and
    // exercise the creator's post-expiry reclaim (direct links keep the real
    // window — their claim leg must not race it).
    env: {
      VITE_ZKMONEY_API_URL: "http://analytics.e2e.invalid",
      VITE_E2E_EMAIL_CLAIM_WINDOW_SECONDS: "90",
    },
    port: PORT,
    timeout: 420_000,
    reuseExistingServer: !!process.env.PW_REUSE_SERVER,
  },
})
