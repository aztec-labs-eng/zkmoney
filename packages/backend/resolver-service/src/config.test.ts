import { afterEach, describe, expect, it, vi } from "vitest"

import { loadConfig } from "./config.js"

const CURRENT = `0x${"01".repeat(32)}`
const RETIRED = `0x${"02".repeat(32)}`
const OPERATOR = "0x00000000000000000000000000000000000000e4"

function stubEnv(overrides: Record<string, string>) {
  const env: Record<string, string> = {
    OXIDE_RESOLVER_PRIVATE_KEY: CURRENT,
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

  it("reads the operator's current key, then its retired keys, and its address", () => {
    stubEnv({ OXIDE_RESOLVER_PRIVATE_KEY: `${CURRENT}, ${RETIRED}` })
    const config = loadConfig()
    expect({
      keys: config.operatorPrivateKeys.map((key) => Buffer.from(key).toString("hex")),
      operator: config.operatorAddress.toString(),
      fromBlock: config.handoverFromBlock,
    }).toEqual({ keys: ["01".repeat(32), "02".repeat(32)], operator: OPERATOR, fromBlock: 0n })
  })

  it.each([
    [
      "a key of 31 bytes",
      { OXIDE_RESOLVER_PRIVATE_KEY: `0x${"01".repeat(31)}` },
      /32-byte hex keys/,
    ],
    ["an empty key", { OXIDE_RESOLVER_PRIVATE_KEY: `${CURRENT},` }, /32-byte hex keys/],
    [
      "no operator address",
      { OXIDE_RESOLVER_OPERATOR_ADDRESS: "" },
      /OXIDE_RESOLVER_OPERATOR_ADDRESS/,
    ],
    [
      "a from block that is not a number",
      { OXIDE_RESOLVER_HANDOVER_FROM_BLOCK: "latest" },
      /block number/,
    ],
  ])("refuses %s", (_, overrides, refusal) => {
    stubEnv(overrides)
    expect(() => loadConfig()).toThrow(refusal)
  })
})
