import { afterEach, beforeEach, describe, expect, test } from "vitest"
import { resolveConfig, XMTP_ENVS } from "../src/config.ts"

const ENV_KEYS = [
  "ENS_GATEWAY_URL",
  "AZTEC_NODE_URL",
  "XMTP_BOT_ENV",
  "ROLLUP_ID",
  "NETWORK",
  "XMTP_BOT_HOME",
  "EXPO_PUBLIC_ENS_GATEWAY_URL",
  "EXPO_PUBLIC_AZTEC_NODE_URL",
  "VITE_ENS_GATEWAY_URL",
  "VITE_AZTEC_NODE_URL",
  // Without clearing these a developer or runner that exports one turns the fixture-fed cases
  // into something else — and a stray profile URL makes them fetch the wrong document.
  "XMTP_BOT_CONFIG_PROFILE_URL",
  "XMTP_BOT_CONFIG_EXPECTED_PROFILE_ID",
  "XMTP_BOT_CONFIG_VERSION",
  "L1_RPC_URL",
  "VITE_L1_RPC_URL",
] as const

const PROFILE_URL = "http://localhost:8083/profiles/sandbox.json"
const CLASS_ID = `0x${"11".repeat(32)}`
const FACTORY = `0x${"ab".repeat(20)}`

type Json = Record<string, unknown>

/** A sandbox-shaped document: localhost everywhere, one version named by `current`. */
function sandboxProfile(overrides: Json = {}): Json {
  return {
    profileId: "sandbox",
    network: "sandbox",
    publishedAt: "2026-08-12T00:00:00Z",
    expiresAt: "2126-08-12T00:00:00Z",
    shared: {
      l1ChainId: 31337,
      xmtpEnv: "local",
      rollupVersion: "1",
    },
    current: "0.0.1",
    versions: {
      "0.0.1": {
        schemaVersion: "1",
        deployedAt: "2026-08-12T00:00:00Z",
        nodeUrl: "http://profile-node.test",
        l1RpcUrl: "http://profile-l1.test",
        accountServiceUrl: "http://localhost:5060",
        zkmoneyApiUrl: "http://localhost:5090",
        paylinkDomain: "http://localhost:5173",
        oxide: {
          manifestUrl: "http://localhost:8083/oxide/sandbox.json",
          stack: "v5",
          expectedEntryTimestamp: "2026-08-01T09:00:00.000Z",
        },
        contracts: {
          accountFactory: { address: FACTORY },
          sponsorFPC: { address: CLASS_ID, classId: CLASS_ID },
        },
      },
    },
    ...overrides,
  }
}

/** A staging-shaped testnet document: https everywhere. */
function testnetProfile(): Json {
  return {
    profileId: "staging",
    network: "testnet",
    publishedAt: "2026-08-12T00:00:00Z",
    shared: {
      l1ChainId: 11155111,
      xmtpEnv: "dev",
      rollupVersion: "1",
    },
    current: "0.0.1",
    versions: {
      "0.0.1": {
        schemaVersion: "1",
        deployedAt: "2026-08-12T00:00:00Z",
        nodeUrl: "https://node.example",
        l1RpcUrl: "https://l1.example",
        accountServiceUrl: "https://account.example",
        zkmoneyApiUrl: "https://api.example",
        paylinkDomain: "https://paylink.example",
        oxide: {
          manifestUrl: "https://oxide.example/staging.json",
          stack: "v5",
          expectedGitSha: "a".repeat(40),
          expectedEntryTimestamp: "2026-08-01T09:00:00.000Z",
        },
        contracts: {
          accountFactory: { address: FACTORY },
          sponsorFPC: { address: CLASS_ID, classId: CLASS_ID },
        },
      },
    },
  }
}

function serving(doc: Json): typeof fetch {
  return (async () => ({
    ok: true,
    status: 200,
    json: async () => doc,
  })) as unknown as typeof fetch
}

/** Resolve against a served document; overrides merge on top of the profile plumbing. */
function resolve(overrides: Json = {}, doc: Json = sandboxProfile()) {
  return resolveConfig({ configProfileUrl: PROFILE_URL, fetchImpl: serving(doc), ...overrides })
}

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

  test("throws without a profile URL", async () => {
    await expect(resolveConfig()).rejects.toThrow(/XMTP_BOT_CONFIG_PROFILE_URL/)
  })

  test("resolves endpoints, identity and the oxide pointer from the document", async () => {
    const cfg = await resolve()
    expect(cfg.ensGatewayUrl).toBe("")
    expect(cfg.aztecNodeUrl).toBe("http://profile-node.test")
    expect(cfg.l1RpcUrl).toBe("http://profile-l1.test")
    expect(cfg.l1ChainId).toBe(31337)
    expect(cfg.xmtpEnv).toBe("local")
    expect(cfg.network).toBe("sandbox")
    expect(cfg.snapshot.contracts.sponsorFPC?.classId).toBe(CLASS_ID)
    expect(cfg.oxidePointer).toEqual({
      manifestUrl: "http://localhost:8083/oxide/sandbox.json",
      version: "v5",
      expectedGitSha: undefined,
    })
    // Empty default — CLI auto-fetches rollup address from the Aztec node at runtime
    // so it stays in sync with the mobile app's convention.
    expect(cfg.rollupId).toBe("")
  })

  test("a testnet document supplies the testnet identity", async () => {
    const cfg = await resolve({}, testnetProfile())
    expect(cfg.network).toBe("testnet")
    expect(cfg.l1ChainId).toBe(11155111)
    expect(cfg.aztecNodeUrl).toBe("https://node.example")
    expect(cfg.oxidePointer.expectedGitSha).toBe("a".repeat(40))
  })

  test("endpoint env vars override the document; identity values do not move", async () => {
    process.env.ENS_GATEWAY_URL = "http://other:9000"
    process.env.AZTEC_NODE_URL = "http://env-node:1"
    process.env.L1_RPC_URL = "http://env-l1:1"
    process.env.XMTP_BOT_ENV = "production"
    const cfg = await resolve()
    expect(cfg.ensGatewayUrl).toBe("http://other:9000")
    expect(cfg.aztecNodeUrl).toBe("http://env-node:1")
    expect(cfg.l1RpcUrl).toBe("http://env-l1:1")
    expect(cfg.xmtpEnv).toBe("production")
    // The oxide pointer and the chain id come from the document alone.
    expect(cfg.oxidePointer.manifestUrl).toBe("http://localhost:8083/oxide/sandbox.json")
    expect(cfg.l1ChainId).toBe(31337)
  })

  test("overrides beat env vars", async () => {
    process.env.ENS_GATEWAY_URL = "http://env-wins:1"
    const cfg = await resolve({ ensGatewayUrl: "http://override-wins:2" })
    expect(cfg.ensGatewayUrl).toBe("http://override-wins:2")
  })

  test("frontend public env vars are used as fallbacks", async () => {
    process.env.EXPO_PUBLIC_ENS_GATEWAY_URL = "https://ens.staging.zk.money"
    process.env.EXPO_PUBLIC_AZTEC_NODE_URL = "https://node.staging.zk.money"

    const cfg = await resolve()

    expect(cfg.ensGatewayUrl).toBe("https://ens.staging.zk.money")
    expect(cfg.aztecNodeUrl).toBe("https://node.staging.zk.money")
  })

  test("unprefixed env vars beat frontend public env vars", async () => {
    process.env.ENS_GATEWAY_URL = "https://ens.override"
    process.env.EXPO_PUBLIC_ENS_GATEWAY_URL = "https://ens.frontend"

    const cfg = await resolve()

    expect(cfg.ensGatewayUrl).toBe("https://ens.override")
  })

  test("invalid xmtp env value is rejected", async () => {
    await expect(resolve({ xmtpEnv: "mainnet" })).rejects.toThrow(/Invalid XMTP env/)
  })

  test("all three valid xmtp envs resolve", async () => {
    for (const env of XMTP_ENVS) {
      const cfg = await resolve({ xmtpEnv: env })
      expect(cfg.xmtpEnv).toBe(env)
    }
  })

  test("home override takes precedence over XMTP_BOT_HOME env", async () => {
    process.env.XMTP_BOT_HOME = "/env/path"
    const cfg = await resolve({ home: "/explicit/path" })
    expect(cfg.home).toBe("/explicit/path")
  })

  test("an explicit network agreeing with the document is accepted", async () => {
    const cfg = await resolve({ network: "sandbox" })
    expect(cfg.network).toBe("sandbox")
  })

  test("an explicit network disagreeing with the document is fatal", async () => {
    await expect(resolve({ network: "testnet" })).rejects.toThrow(
      /Profile is for network "sandbox" but "testnet" was requested/,
    )
  })

  test("a wrong-identity document is fatal", async () => {
    process.env.XMTP_BOT_CONFIG_EXPECTED_PROFILE_ID = "staging"
    await expect(resolve()).rejects.toThrow(/identifies as "sandbox"/)
  })
})
