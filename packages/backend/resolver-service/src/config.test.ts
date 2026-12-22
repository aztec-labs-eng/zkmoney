import { afterEach, describe, expect, it, vi } from "vitest"

import { loadConfig, loadIndexerConfig } from "./config.js"

const KEY = `0x${"01".repeat(32)}`
const OPERATOR = "0x00000000000000000000000000000000000000e4"

function stubEnv(overrides: Record<string, string>) {
  const env: Record<string, string> = {
    OXIDE_RESOLVER_PRIVATE_KEY: KEY,
    OXIDE_RESOLVER_OPERATOR_ADDRESS: OPERATOR,
    OXIDE_RESOLVER_NAME_REGISTRY_ADDRESS: "0x00000000000000000000000000000000000000cc",
    OXIDE_RESOLVER_ADDRESS: "0x00000000000000000000000000000000000000aa",
    OXIDE_RESOLVER_L1_RPC_URL: "http://127.0.0.1:8545",
    OXIDE_RESOLVER_DEPOSIT_TOKENS: "0x00000000000000000000000000000000000000d9",
    OXIDE_RESOLVER_DATA_DIR: "/tmp/resolver",
    OXIDE_RESOLVER_REDIS_URL: "memory:",
    ...overrides,
  }
  for (const [name, value] of Object.entries(env)) vi.stubEnv(name, value)
}

describe("loadConfig", () => {
  afterEach(() => {
    vi.unstubAllEnvs()
  })

  it("reads the operator's key and its address", () => {
    stubEnv({})
    const config = loadConfig()
    expect({
      key: Buffer.from(config.operatorPrivateKey).toString("hex"),
      operator: config.operatorAddress.toString(),
    }).toEqual({ key: "01".repeat(32), operator: OPERATOR })
  })

  it.each([
    [
      "a key of 31 bytes",
      { OXIDE_RESOLVER_PRIVATE_KEY: `0x${"01".repeat(31)}` },
      /32-byte hex key/,
    ],
    ["two keys", { OXIDE_RESOLVER_PRIVATE_KEY: `${KEY},${KEY}` }, /32-byte hex key/],
    [
      "no operator address",
      { OXIDE_RESOLVER_OPERATOR_ADDRESS: "" },
      /OXIDE_RESOLVER_OPERATOR_ADDRESS/,
    ],
  ])("refuses %s", (_, overrides, refusal) => {
    stubEnv(overrides)
    expect(() => loadConfig()).toThrow(refusal)
  })
})

describe("loadIndexerConfig", () => {
  afterEach(() => {
    vi.unstubAllEnvs()
  })

  // The indexer opens no handover, so it runs without the operator's key, the deposit tokens and the limiter.
  it("reads where the handovers are and the SQL store", () => {
    stubEnv({
      OXIDE_RESOLVER_PRIVATE_KEY: "",
      OXIDE_RESOLVER_ADDRESS: "",
      OXIDE_RESOLVER_DEPOSIT_TOKENS: "",
      OXIDE_RESOLVER_REDIS_URL: "",
      OXIDE_RESOLVER_MODE: "indexer",
      OXIDE_RESOLVER_DB_URL: "postgres://resolver@db/resolver",
    })
    const config = loadIndexerConfig()
    expect({
      mode: config.mode,
      operator: config.operatorAddress.toString(),
      dbUrl: config.dbUrl,
    }).toEqual({
      mode: "indexer",
      operator: OPERATOR,
      dbUrl: "postgres://resolver@db/resolver",
    })
    expect(() => loadConfig()).toThrow(/runs no gateway/)
  })

  it("refuses to run without the SQL store", () => {
    stubEnv({ OXIDE_RESOLVER_MODE: "indexer" })
    expect(() => loadIndexerConfig()).toThrow(/OXIDE_RESOLVER_DB_URL/)
  })
})
