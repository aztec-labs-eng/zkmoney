import { describe, it, expect } from "vitest"
import { assertChainMatchesNetwork, loadConfig } from "../config"

describe("assertChainMatchesNetwork", () => {
  it("accepts matching testnet/sepolia and mainnet/1", () => {
    expect(() => assertChainMatchesNetwork("testnet", 11155111)).not.toThrow()
    expect(() => assertChainMatchesNetwork("mainnet", 1)).not.toThrow()
  })
  it("throws on a chain/network mismatch (testnet token at chainId 1)", () => {
    expect(() => assertChainMatchesNetwork("testnet", 1)).toThrow()
    expect(() => assertChainMatchesNetwork("mainnet", 11155111)).toThrow()
  })
  it("accepts sandbox with any chainId (local dev)", () => {
    expect(() => assertChainMatchesNetwork("sandbox", 31337)).not.toThrow()
    expect(() => assertChainMatchesNetwork("sandbox", 11155111)).not.toThrow()
  })
  it("throws on an unknown network", () => {
    expect(() => assertChainMatchesNetwork("staging", 1)).toThrow()
  })
})

const ENV: Record<string, string | undefined> = {
  VITE_GATEWAY_URL: "https://ens.dev.zk.money",
  VITE_PAYLINK_STORAGE_URL: "https://paylink.dev.zk.money",
  VITE_BASE_DOMAIN: "dev.zk.money",
  VITE_NETWORK: "testnet",
  VITE_L1_CHAIN_ID: "11155111",
  VITE_TOKEN_ADDRESS: "0x1111111111111111111111111111111111111111",
}

describe("loadConfig", () => {
  it("loads a well-formed env", () => {
    const cfg = loadConfig(ENV)
    expect(cfg.network).toBe("testnet")
    expect(cfg.chainId).toBe(11155111)
    expect(cfg.gatewayUrl).toBe("https://ens.dev.zk.money")
    expect(cfg.paylinkStorageUrl).toBe("https://paylink.dev.zk.money")
    expect(cfg.baseDomain).toBe("dev.zk.money")
  })
  it("throws when a required var is missing", () => {
    expect(() => loadConfig({ ...ENV, VITE_GATEWAY_URL: undefined })).toThrow(/VITE_GATEWAY_URL/)
    expect(() => loadConfig({ ...ENV, VITE_PAYLINK_STORAGE_URL: undefined })).toThrow(
      /VITE_PAYLINK_STORAGE_URL/,
    )
  })
  it("throws on a chain/network mismatch", () => {
    expect(() => loadConfig({ ...ENV, VITE_L1_CHAIN_ID: "1" })).toThrow()
  })
})
