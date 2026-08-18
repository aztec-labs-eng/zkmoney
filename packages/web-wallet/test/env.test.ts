// @vitest-environment node
import { Network } from "@obsidion/sdk"
import { describe, expect, it } from "vitest"
import { loadConfig } from "../src/config/env"

// Profile boot seeds these from the version's pointer before `loadConfig` runs; tests supply them
// the same way.
const oxideEnv = {
  VITE_OXIDE_MANIFEST_URL: "https://example.test/staging.json",
  VITE_OXIDE_VERSION: "v5",
}

const sandboxEnv = { ...oxideEnv }
const testnetEnv = { VITE_NETWORK: "testnet", ...oxideEnv }

describe("loadConfig", () => {
  it("defaults to sandbox with the local stack", () => {
    const config = loadConfig(sandboxEnv)
    expect(config.network).toBe(Network.SANDBOX)
    expect(config.nodeUrl).toBe("http://localhost:8080")
    expect(config.oxideProfile.manifestUrl).toBe("https://example.test/staging.json")
    expect(config.l1ChainId).toBe(31337)
    expect(config.l1Chain.id).toBe(31337)
  })

  it("rejects an unknown network", () => {
    expect(() => loadConfig({ VITE_NETWORK: "stagenet" })).toThrow(/Unknown VITE_NETWORK/)
  })

  it("throws without the oxide pointer", () => {
    expect(() => loadConfig({ VITE_NETWORK: "testnet" })).toThrow(/No oxide manifest pointer/)
  })

  describe("enclaveUrl", () => {
    it("dials the manifest's enclaveUrl off sandbox, and proxies on sandbox", () => {
      // Empty = "use the manifest's own enclaveUrl" — the URL attestation binds to portal/pcr0.
      expect(loadConfig(testnetEnv).enclaveUrl).toBe("")
      // Sandbox's mock TEE serves no CORS, so it has to stay same-origin.
      expect(loadConfig(sandboxEnv).enclaveUrl).toBe("/svc/enclave")
    })

    it("honors an explicit proxy override for a CORS-free tier", () => {
      expect(loadConfig({ ...testnetEnv, VITE_ENCLAVE_URL: "/svc/enclave" }).enclaveUrl).toBe(
        "/svc/enclave",
      )
    })

    it("takes an injected endpoint ahead of the baked value", () => {
      // The desktop launcher retargets a packaged build this way when it proxies no enclave.
      expect(
        loadConfig(
          { ...testnetEnv, VITE_ENCLAVE_URL: "/svc/enclave" },
          {
            enclaveUrl: "https://enclave.example/rpc",
          },
        ).enclaveUrl,
      ).toBe("https://enclave.example/rpc")
    })
  })


  describe("accountServiceTestMode fails closed", () => {
    it("defaults ON only for sandbox", () => {
      expect(loadConfig(sandboxEnv).accountServiceTestMode).toBe(true)
      expect(loadConfig(testnetEnv).accountServiceTestMode).toBe(false)
    })

    it("honors an explicit flag on sandbox/testnet", () => {
      expect(
        loadConfig({ ...sandboxEnv, VITE_ACCOUNT_SERVICE_TEST_MODE: "false" })
          .accountServiceTestMode,
      ).toBe(false)
      expect(
        loadConfig({ ...testnetEnv, VITE_ACCOUNT_SERVICE_TEST_MODE: "true" })
          .accountServiceTestMode,
      ).toBe(true)
    })

    it("refuses the bypass on mainnet", () => {
      expect(() =>
        loadConfig({ ...oxideEnv, VITE_NETWORK: "mainnet", VITE_ACCOUNT_SERVICE_TEST_MODE: "true" }),
      ).toThrow(/mainnet/)
    })
  })

  describe("predicate screening config", () => {
    const complete = {
      VITE_PREDICATE_API_KEY: "key",
      VITE_PREDICATE_VERIFICATION_HASH: "x-managed-policy-abc",
      VITE_PREDICATE_CHAIN: "ethereum-sepolia",
    }

    it("is off when unset", () => {
      expect(loadConfig(sandboxEnv).predicate).toBeUndefined()
      expect(loadConfig(testnetEnv).predicate).toBeUndefined()
    })

    it("parses the complete triple, defaulting baseUrl to the same-origin proxy", () => {
      // Predicate serves no CORS — the default must be the /svc/predicate proxy, never direct.
      expect(loadConfig({ ...testnetEnv, ...complete }).predicate).toEqual({
        apiKey: "key",
        verificationHash: "x-managed-policy-abc",
        chain: "ethereum-sepolia",
        baseUrl: "/svc/predicate",
      })
    })

    it("honors the staging base URL", () => {
      const config = loadConfig({
        ...testnetEnv,
        ...complete,
        VITE_PREDICATE_BASE_URL: "https://staging.api.predicate.io",
      })
      expect(config.predicate?.baseUrl).toBe("https://staging.api.predicate.io")
    })

    it("rejects a partial credential pair", () => {
      expect(() => loadConfig({ ...sandboxEnv, VITE_PREDICATE_API_KEY: "key" })).toThrow(
        /Partial Predicate/,
      )
      expect(() =>
        loadConfig({ ...sandboxEnv, ...complete, VITE_PREDICATE_CHAIN: undefined }),
      ).toThrow(/Partial Predicate/)
    })

    it("chain/baseUrl alone (committed env file, credentials elsewhere) stay inert", () => {
      const config = loadConfig({
        ...testnetEnv,
        VITE_PREDICATE_CHAIN: "ethereum-sepolia",
        VITE_PREDICATE_BASE_URL: "https://staging.api.predicate.io",
      })
      expect(config.predicate).toBeUndefined()
    })

    it("mainnet refuses to build unscreened", () => {
      // No build bakes an oxide pointer; supply one so the predicate check is what fires.
      const mainnetEnv = {
        VITE_NETWORK: "mainnet",
        VITE_OXIDE_MANIFEST_URL: "https://example.test/prod.json",
        VITE_OXIDE_VERSION: "v5",
      }
      expect(() => loadConfig(mainnetEnv)).toThrow(/requires L1 address screening/)
      expect(loadConfig({ ...mainnetEnv, ...complete }).predicate).toBeDefined()
    })
  })

  it("resolves the oxide pointer from VITE_OXIDE_*", () => {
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
