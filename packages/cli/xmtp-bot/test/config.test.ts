import { afterEach, beforeEach, describe, expect, test } from "vitest"
import { resolveConfig, XMTP_ENVS } from "../src/config.ts"

const ENV_KEYS = [
  "ENS_GATEWAY_URL",
  "ADDRESS_REGISTRY_URL",
  "BRIDGE_RELAYER_URL",
  "RELAYER_URL",
  "AZTEC_NODE_URL",
  "L1_RPC_URL",
  "L1_CHAIN_ID",
  "L1_DEPOSITOR_PRIVATE_KEY",
  "DEPOSITOR_PRIVATE_KEY",
  "L1_TOKEN_ADDRESS",
  "XMTP_BOT_ENV",
  "ROLLUP_ID",
  "NETWORK",
  "XMTP_BOT_HOME",
] as const

describe("resolveConfig", () => {
  const saved: Record<string, string | undefined> = {}

  beforeEach(() => {
    for (const k of ENV_KEYS) {
      saved[k] = process.env[k]
      delete process.env[k]
    }
    process.env.XMTP_BOT_HOME = "/tmp/xmtp-bot-test"
  })

  afterEach(() => {
    for (const k of ENV_KEYS) {
      if (saved[k] === undefined) delete process.env[k]
      else process.env[k] = saved[k]
    }
  })

  test("returns sandbox defaults with no env or flags", () => {
    const cfg = resolveConfig()
    expect(cfg.ensGatewayUrl).toBe("http://localhost:5030")
    expect(cfg.addressRegistryUrl).toBe("http://localhost:8082")
    expect(cfg.bridgeRelayerUrl).toBe("http://localhost:3457")
    expect(cfg.aztecNodeUrl).toBe("http://localhost:8080")
    expect(cfg.l1RpcUrl).toBe("http://localhost:8545")
    expect(cfg.l1ChainId).toBe(31337)
    expect(cfg.l1DepositorPrivateKey).toMatch(/^0x[0-9a-f]{64}$/)
    expect(cfg.xmtpEnv).toBe("dev")
    expect(cfg.network).toBe("sandbox")
    // Empty default — CLI auto-fetches rollup address from the Aztec node at runtime
    // so it stays in sync with the mobile app's convention.
    expect(cfg.rollupId).toBe("")
  })

  test("env vars override defaults", () => {
    process.env.ENS_GATEWAY_URL = "http://other:9000"
    process.env.BRIDGE_RELAYER_URL = "http://relayer:3457"
    process.env.L1_RPC_URL = "http://l1:8545"
    process.env.L1_CHAIN_ID = "12345"
    process.env.L1_DEPOSITOR_PRIVATE_KEY = "0x" + "ab".repeat(32)
    process.env.L1_TOKEN_ADDRESS = "0x" + "cd".repeat(20)
    process.env.XMTP_BOT_ENV = "production"
    process.env.NETWORK = "testnet"
    const cfg = resolveConfig()
    expect(cfg.ensGatewayUrl).toBe("http://other:9000")
    expect(cfg.bridgeRelayerUrl).toBe("http://relayer:3457")
    expect(cfg.l1RpcUrl).toBe("http://l1:8545")
    expect(cfg.l1ChainId).toBe(12345)
    expect(cfg.l1DepositorPrivateKey).toBe("0x" + "ab".repeat(32))
    expect(cfg.l1TokenAddress).toBe("0x" + "cd".repeat(20))
    expect(cfg.xmtpEnv).toBe("production")
    expect(cfg.network).toBe("testnet")
  })

  test("overrides beat env vars", () => {
    process.env.ENS_GATEWAY_URL = "http://env-wins:1"
    process.env.BRIDGE_RELAYER_URL = "http://env-relayer:1"
    process.env.L1_RPC_URL = "http://env-l1:1"
    const cfg = resolveConfig({
      ensGatewayUrl: "http://override-wins:2",
      bridgeRelayerUrl: "http://override-relayer:2",
      l1RpcUrl: "http://override-l1:2",
    })
    expect(cfg.ensGatewayUrl).toBe("http://override-wins:2")
    expect(cfg.bridgeRelayerUrl).toBe("http://override-relayer:2")
    expect(cfg.l1RpcUrl).toBe("http://override-l1:2")
  })

  test("RELAYER_URL is accepted as a bridge relayer alias", () => {
    process.env.RELAYER_URL = "http://alias-relayer:3457"
    const cfg = resolveConfig()
    expect(cfg.bridgeRelayerUrl).toBe("http://alias-relayer:3457")
  })

  test("invalid xmtp env value is rejected", () => {
    expect(() => resolveConfig({ xmtpEnv: "mainnet" })).toThrow(/Invalid XMTP env/)
  })

  test("all three valid xmtp envs resolve", () => {
    for (const env of XMTP_ENVS) {
      const cfg = resolveConfig({ xmtpEnv: env })
      expect(cfg.xmtpEnv).toBe(env)
    }
  })

  test("home override takes precedence over XMTP_BOT_HOME env", () => {
    process.env.XMTP_BOT_HOME = "/env/path"
    const cfg = resolveConfig({ home: "/explicit/path" })
    expect(cfg.home).toBe("/explicit/path")
  })

  test("network=testnet defaults aztecNodeUrl to the public testnet RPC", () => {
    const cfg = resolveConfig({ network: "testnet" })
    expect(cfg.network).toBe("testnet")
    expect(cfg.aztecNodeUrl).toBe("https://rpc.testnet.aztec-labs.com")
    expect(cfg.l1RpcUrl).toBe("https://eth-sepolia.public.blastapi.io")
    expect(cfg.l1ChainId).toBe(11155111)
    expect(cfg.l1DepositorPrivateKey).toBeUndefined()
  })

  test("explicit aztecNodeUrl override beats the network-derived default", () => {
    const cfg = resolveConfig({ network: "testnet", aztecNodeUrl: "http://my-node:9999" })
    expect(cfg.aztecNodeUrl).toBe("http://my-node:9999")
  })

  test("invalid network value is rejected", () => {
    expect(() => resolveConfig({ network: "mainnet" })).toThrow(/Invalid network/)
  })

  test("invalid L1 funding config is rejected", () => {
    expect(() => resolveConfig({ l1DepositorPrivateKey: "not-a-key" })).toThrow(
      /Invalid L1 depositor private key/,
    )
    expect(() => resolveConfig({ l1TokenAddress: "not-an-address" })).toThrow(
      /Invalid L1 token address/,
    )
    expect(() => resolveConfig({ l1ChainId: "abc" })).toThrow(/Invalid L1 chain id/)
  })
})
