// @vitest-environment node
/** The card build flag and environment: the Card tab is off by default, and the simulator exists only in `test`. */
import { afterEach, describe, expect, it, vi } from "vitest"

afterEach(() => vi.unstubAllEnvs())

async function load(env: Record<string, string | undefined>) {
  for (const [name, value] of Object.entries(env)) vi.stubEnv(name, value)
  vi.resetModules()
  return import("../../src/config/card")
}

describe("card config", () => {
  it("keeps the Card tab off unless VITE_CARD is true", async () => {
    expect((await load({ VITE_CARD: undefined })).cardEnabled).toBe(false)
    expect((await load({ VITE_CARD: "1" })).cardEnabled).toBe(false)
    expect((await load({ VITE_CARD: "true" })).cardEnabled).toBe(true)
  })

  it("gives the simulator URL only in the test environment", async () => {
    const test = (await load({ VITE_CARD_ENV: "test" })).cardEnv()
    expect(test.env).toBe("test")
    expect(test.urls.sim).toBeDefined()
    const prod = (await load({ VITE_CARD_ENV: "prod", VITE_CARD_SIM_URL: "http://sim" })).cardEnv()
    expect(prod.env).toBe("prod")
    expect(prod.urls.sim).toBeUndefined()
  })

  it("reads the service URLs from the environment, and defaults to the local ports", async () => {
    const custom = (await load({ VITE_CARD_API_URL: "http://card.example" })).cardEnv()
    expect(custom.urls.card).toBe("http://card.example")
    expect(custom.urls.ledger).toContain(":23102")
  })
})
