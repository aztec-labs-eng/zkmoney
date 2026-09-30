// @vitest-environment node
/** The Earn mock rail flag: off unless "true", on for sandbox and staging (testnet), refused on mainnet. */
import { describe, expect, it } from "vitest"
import { loadConfig } from "../src/config/env"

const sandboxEnv = {}
const testnetEnv = { VITE_NETWORK: "testnet" }

// Production deployment with a mainnet chain, screened so the predicate check is not what throws.
const mainnetEnv = {
  VITE_NETWORK: "mainnet",
  VITE_NODE_URL: "https://node.example",
  VITE_L1_RPC_URL: "https://l1.example",
  VITE_PASSKEY_ENVIRONMENT: "production",
  VITE_PREDICATE_VERIFICATION_HASH: "x-managed-policy-abc",
  VITE_PREDICATE_CHAIN: "ethereum-mainnet",
}

describe("VITE_EARN_MOCK_RAIL", () => {
  it("is off when unset, on every network", () => {
    expect(loadConfig(sandboxEnv).earnMockRail).toBe(false)
    expect(loadConfig(testnetEnv).earnMockRail).toBe(false)
    expect(loadConfig(mainnetEnv).earnMockRail).toBe(false)
  })

  it('turns on only with the string "true"', () => {
    expect(loadConfig({ ...testnetEnv, VITE_EARN_MOCK_RAIL: "true" }).earnMockRail).toBe(true)
    expect(loadConfig({ ...testnetEnv, VITE_EARN_MOCK_RAIL: "1" }).earnMockRail).toBe(false)
    expect(loadConfig({ ...testnetEnv, VITE_EARN_MOCK_RAIL: "" }).earnMockRail).toBe(false)
  })

  it("loads with the flag on sandbox and on staging (testnet)", () => {
    expect(() => loadConfig({ ...sandboxEnv, VITE_EARN_MOCK_RAIL: "true" })).not.toThrow()
    expect(() => loadConfig({ ...testnetEnv, VITE_EARN_MOCK_RAIL: "true" })).not.toThrow()
  })

  it("refuses the mock rail on mainnet", () => {
    expect(() => loadConfig({ ...mainnetEnv, VITE_EARN_MOCK_RAIL: "true" })).toThrow(
      /VITE_EARN_MOCK_RAIL=true .* not valid on mainnet/,
    )
  })

  it("an explicit off on mainnet is not a refusal", () => {
    expect(loadConfig({ ...mainnetEnv, VITE_EARN_MOCK_RAIL: "false" }).earnMockRail).toBe(false)
  })
})
