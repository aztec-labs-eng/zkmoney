/**
 * Structural guard between the load harness and the operator's real credentials.
 *
 * `app.ts` runs `dotenv.config({ path: [".env", "../.env"] })` at import, and a local `.env` in
 * this package can hold a live Pimlico key, a live L1 RPC key and a raw domain-owner key. dotenv
 * fills only ABSENT names and skips ones already present, so DELETING a sensitive name is what
 * makes it loadable — the guard occupies each slot with an inert sentinel instead, before any
 * module runs. `assertSensitiveEnvIntact()` proves the sentinels survived every import.
 *
 * `loadConfig` is trapped rather than trusted: it builds live Pimlico / L1 / raw-key config
 * straight from `process.env`, and the harness has no reason to call it. An invocation is
 * recorded and thrown, so a future import that reaches for it fails the run loudly.
 */

import { expect, vi } from "vitest"

/**
 * The sensitive names, pre-seeded so dotenv cannot fill them. Values are deliberately unusable:
 * an accidental read must fail, not reach an endpoint.
 */
export const SENSITIVE_ENV_SENTINELS: Record<string, string> = {
  OXIDE_ACCOUNT_PIMLICO_API_KEY: "load-harness-sentinel-never-a-real-key",
  OXIDE_ACCOUNT_L1_RPC_URL: "http://127.0.0.1:1/load-harness-sentinel",
  OXIDE_ACCOUNT_DOMAIN_OWNER_PRIVATE_KEY: "load-harness-sentinel-not-a-private-key",
  OXIDE_ACCOUNT_PAYMASTER: "load-harness-sentinel-not-an-address",
  OXIDE_ACCOUNT_PAYMASTER_SIGNER_PRIVATE_KEY: "load-harness-sentinel-not-a-private-key",
}

for (const [name, value] of Object.entries(SENSITIVE_ENV_SENTINELS)) {
  process.env[name] = value
}

/** Every `loadConfig()` the run made. Non-empty means the harness reached for real env config. */
export const loadConfigInvocations: string[] = []

vi.mock("../../src/config.js", async (importOriginal) => {
  const actual = (await importOriginal()) as Record<string, unknown>
  const trap = () => {
    loadConfigInvocations.push(new Error("loadConfig").stack ?? "loadConfig")
    throw new Error(
      "the load harness must never call loadConfig() — it builds live Pimlico/L1/raw-key config " +
        "from process.env. Build an AccountServiceConfig literal instead.",
    )
  }
  // Read back by the guard: a mock that failed to apply would otherwise leave every "loadConfig
  // was never called" assertion vacuously true.
  trap.isLoadHarnessTrap = true
  return { ...actual, loadConfig: trap }
})

/** Assert no import repopulated a sensitive name, and that nothing called `loadConfig`. */
export function assertSensitiveEnvIntact(): void {
  for (const [name, value] of Object.entries(SENSITIVE_ENV_SENTINELS)) {
    expect(process.env[name], `${name} was repopulated — a real credential is reachable`).toBe(
      value,
    )
  }
  expect(loadConfigInvocations, "loadConfig was invoked").toEqual([])
}
