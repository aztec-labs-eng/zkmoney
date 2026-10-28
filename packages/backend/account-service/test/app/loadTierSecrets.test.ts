import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

// Stub the SSM loader so this asserts the boot wiring — the exact service string
// and the OBSIDION_TIER gating — without touching AWS. The mock path must resolve
// to @obsidion/service-runtime/secrets, the same module app.ts imports (from
// account-service/ that is "../../src/…"; from account-service/test/ it is "../../../src/…").
const { loadSecretsIntoEnv } = vi.hoisted(() => ({
  loadSecretsIntoEnv: vi.fn(async () => {}),
}))
vi.mock("@obsidion/service-runtime/secrets", () => ({ loadSecretsIntoEnv }))

import { loadTierSecrets } from "../../app.js"

const ORIGINAL_TIER = process.env.OBSIDION_TIER

beforeEach(() => {
  loadSecretsIntoEnv.mockClear()
})

afterEach(() => {
  if (ORIGINAL_TIER === undefined) delete process.env.OBSIDION_TIER
  else process.env.OBSIDION_TIER = ORIGINAL_TIER
})

describe("loadTierSecrets — boot-time SSM wiring", () => {
  it("loads the account-service bundle for the active tier when OBSIDION_TIER is set", async () => {
    process.env.OBSIDION_TIER = "staging"
    await loadTierSecrets()
    // A wrong service string or a dropped call site silently boots the task with no
    // DATABASE_URL/OXIDE_ACCOUNT_* — the exact regression the createApp(config) tests miss.
    expect(loadSecretsIntoEnv).toHaveBeenCalledTimes(1)
    expect(loadSecretsIntoEnv).toHaveBeenCalledWith({
      environment: "staging",
      service: "account-service",
    })
  })

  it("is a no-op off-tier (OBSIDION_TIER unset), so local dev is unaffected", async () => {
    delete process.env.OBSIDION_TIER
    await loadTierSecrets()
    expect(loadSecretsIntoEnv).not.toHaveBeenCalled()
  })
})
