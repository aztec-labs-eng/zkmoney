// @vitest-environment node
import { Network } from "@obsidion/sdk"
import { describe, expect, it } from "vitest"
import { loadConfig } from "../src/config/env"

const testnetEnv = {
  VITE_NETWORK: "testnet",
  // testnet has a shipped OXIDE_ENV_PROFILES entry; no overrides needed.
}

describe("loadConfig", () => {
  it("defaults to sandbox with the local stack", () => {
    const config = loadConfig({})
    expect(config.network).toBe(Network.SANDBOX)
    expect(config.nodeUrl).toBe("http://localhost:8080")
    expect(config.oxideProfile.manifestUrl).toBe("http://localhost:8082/oxide/sandbox.json")
    expect(config.l1ChainId).toBe(31337)
    expect(config.l1Chain.id).toBe(31337)
  })

  it("rejects an unknown network", () => {
    expect(() => loadConfig({ VITE_NETWORK: "stagenet" })).toThrow(/Unknown VITE_NETWORK/)
  })

  describe("accountServiceTestMode fails closed", () => {
    it("defaults ON only for sandbox", () => {
      expect(loadConfig({}).accountServiceTestMode).toBe(true)
      expect(loadConfig(testnetEnv).accountServiceTestMode).toBe(false)
    })

    it("honors an explicit flag on sandbox/testnet", () => {
      expect(loadConfig({ VITE_ACCOUNT_SERVICE_TEST_MODE: "false" }).accountServiceTestMode).toBe(
        false,
      )
      expect(
        loadConfig({ ...testnetEnv, VITE_ACCOUNT_SERVICE_TEST_MODE: "true" })
          .accountServiceTestMode,
      ).toBe(true)
    })

    it("refuses the bypass on mainnet", () => {
      expect(() =>
        loadConfig({ VITE_NETWORK: "mainnet", VITE_ACCOUNT_SERVICE_TEST_MODE: "true" }),
      ).toThrow(/mainnet/)
    })
  })

  describe("asyncOnboarding is strict opt-in", () => {
    it("defaults off and only 'true' enables it", () => {
      expect(loadConfig({}).asyncOnboarding).toBe(false)
      expect(loadConfig({ VITE_ASYNC_ONBOARDING: "true" }).asyncOnboarding).toBe(true)
      expect(loadConfig({ VITE_ASYNC_ONBOARDING: "1" }).asyncOnboarding).toBe(false)
      expect(loadConfig({ VITE_ASYNC_ONBOARDING: "TRUE" }).asyncOnboarding).toBe(false)
    })
  })

  it("VITE_OXIDE_* overrides the baked profile", () => {
    const config = loadConfig({
      VITE_OXIDE_MANIFEST_URL: "https://example.test/manifest.json",
      VITE_OXIDE_VERSION: "v9",
      VITE_OXIDE_EXPECTED_GIT_SHA: "abc123",
    })
    expect(config.oxideProfile).toEqual({
      manifestUrl: "https://example.test/manifest.json",
      version: "v9",
      expectedGitSha: "abc123",
    })
  })
})
