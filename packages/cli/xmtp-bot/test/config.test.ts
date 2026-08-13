import { afterEach, beforeEach, describe, expect, test } from "vitest"
import { resolveConfig, XMTP_ENVS } from "../src/config.ts"

const ENV_KEYS = [
  "ENS_GATEWAY_URL",
  "ADDRESS_REGISTRY_URL",
  "AZTEC_NODE_URL",
  "XMTP_BOT_ENV",
  "ROLLUP_ID",
  "NETWORK",
  "XMTP_BOT_HOME",
  "EXPO_PUBLIC_ENS_GATEWAY_URL",
  "EXPO_PUBLIC_ADDRESS_REGISTRY_URL",
  "EXPO_PUBLIC_AZTEC_NODE_URL",
  "VITE_ENS_GATEWAY_URL",
  "VITE_ADDRESS_REGISTRY_URL",
  "VITE_AZTEC_NODE_URL",
  // Newly consumed. Without clearing these a developer or runner that exports one turns the
  // "defaults" cases into something else — and a stray profile URL makes them fetch.
  "XMTP_BOT_CONFIG_PROFILE_URL",
  "XMTP_BOT_CONFIG_EXPECTED_PROFILE_ID",
  "XMTP_BOT_CONFIG_VERSION",
  "L1_RPC_URL",
  "VITE_L1_RPC_URL",
  "OXIDE_MANIFEST_URL",
  "OXIDE_MANIFEST_VERSION",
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

  test("returns sandbox defaults with no env or flags", async () => {
    const cfg = await resolveConfig()
    expect(cfg.ensGatewayUrl).toBe("")
    expect(cfg.addressRegistryUrl).toBe("http://localhost:8082")
    expect(cfg.aztecNodeUrl).toBe("http://localhost:8080")
    expect(cfg.xmtpEnv).toBe("dev")
    expect(cfg.network).toBe("sandbox")
    // Empty default — CLI auto-fetches rollup address from the Aztec node at runtime
    // so it stays in sync with the mobile app's convention.
    expect(cfg.rollupId).toBe("")
  })

  test("env vars override defaults", async () => {
    process.env.ENS_GATEWAY_URL = "http://other:9000"
    process.env.XMTP_BOT_ENV = "production"
    process.env.NETWORK = "testnet"
    const cfg = await resolveConfig()
    expect(cfg.ensGatewayUrl).toBe("http://other:9000")
    expect(cfg.xmtpEnv).toBe("production")
    expect(cfg.network).toBe("testnet")
  })

  test("overrides beat env vars", async () => {
    process.env.ENS_GATEWAY_URL = "http://env-wins:1"
    const cfg = await resolveConfig({ ensGatewayUrl: "http://override-wins:2" })
    expect(cfg.ensGatewayUrl).toBe("http://override-wins:2")
  })

  test("frontend public env vars are used as fallbacks", async () => {
    process.env.EXPO_PUBLIC_ENS_GATEWAY_URL = "https://ens.staging.zk.money"
    process.env.EXPO_PUBLIC_ADDRESS_REGISTRY_URL =
      "https://addresses.staging.zk.money/addresses/latest.json"
    process.env.EXPO_PUBLIC_AZTEC_NODE_URL = "https://node.staging.zk.money"

    const cfg = await resolveConfig()

    expect(cfg.ensGatewayUrl).toBe("https://ens.staging.zk.money")
    expect(cfg.addressRegistryUrl).toBe(
      "https://addresses.staging.zk.money/addresses/latest.json",
    )
    expect(cfg.aztecNodeUrl).toBe("https://node.staging.zk.money")
  })

  test("unprefixed env vars beat frontend public env vars", async () => {
    process.env.ENS_GATEWAY_URL = "https://ens.override"
    process.env.EXPO_PUBLIC_ENS_GATEWAY_URL = "https://ens.frontend"

    const cfg = await resolveConfig()

    expect(cfg.ensGatewayUrl).toBe("https://ens.override")
  })

  test("invalid xmtp env value is rejected", async () => {
    await expect(resolveConfig({ xmtpEnv: "mainnet" })).rejects.toThrow(/Invalid XMTP env/)
  })

  test("all three valid xmtp envs resolve", async () => {
    for (const env of XMTP_ENVS) {
      const cfg = await resolveConfig({ xmtpEnv: env })
      expect(cfg.xmtpEnv).toBe(env)
    }
  })

  test("home override takes precedence over XMTP_BOT_HOME env", async () => {
    process.env.XMTP_BOT_HOME = "/env/path"
    const cfg = await resolveConfig({ home: "/explicit/path" })
    expect(cfg.home).toBe("/explicit/path")
  })

  test("network=testnet defaults aztecNodeUrl to the public testnet RPC", async () => {
    const cfg = await resolveConfig({ network: "testnet" })
    expect(cfg.network).toBe("testnet")
    expect(cfg.aztecNodeUrl).toBe("https://v5.testnet.rpc.aztec-labs.com")
  })

  test("explicit aztecNodeUrl override beats the network-derived default", async () => {
    const cfg = await resolveConfig({ network: "testnet", aztecNodeUrl: "http://my-node:9999" })
    expect(cfg.aztecNodeUrl).toBe("http://my-node:9999")
  })

  test("invalid network value is rejected", async () => {
    await expect(resolveConfig({ network: "mainnet" })).rejects.toThrow(/Invalid network/)
  })
})
