import { afterEach, describe, expect, test, vi } from "vitest"

import { resolveConfig } from "../src/config.ts"
import { ensureCreate2Funded } from "../src/funding.ts"

afterEach(() => {
  vi.unstubAllGlobals()
})

function makeConfig(overrides: Parameters<typeof resolveConfig>[0] = {}) {
  return resolveConfig({
    home: "/tmp/xmtp-bot-test",
    ensGatewayUrl: "http://gateway.test",
    addressRegistryUrl: "http://registry.test",
    aztecNodeUrl: "http://aztec.test",
    network: "sandbox",
    rollupId: "rollup-test",
    ...overrides,
  })
}

describe("ensureCreate2Funded", () => {
  test("returns immediately when the bot already has enough private balance", async () => {
    let fetchCalled = false
    vi.stubGlobal("fetch", async () => {
      fetchCalled = true
      return new Response("", { status: 500 })
    })

    const result = await ensureCreate2Funded({
      tag: "alice",
      amount: "1",
      tokenDecimals: 6,
      getBalance: async () => 1_000_000n,
      config: makeConfig(),
    })

    expect(result.funded).toBe(false)
    expect(result.balance).toBe(1_000_000n)
    expect(fetchCalled).toBe(false)
  })

  test("rejects amounts below one atomic unit", async () => {
    await expect(
      ensureCreate2Funded({
        tag: "alice",
        amount: "0.0000001",
        tokenDecimals: 6,
        getBalance: async () => 0n,
        config: makeConfig(),
      }),
    ).rejects.toThrow(/at least one atomic unit/)
  })

  test("requires an L1 depositor key when balance is insufficient", async () => {
    let fetchCalled = false
    vi.stubGlobal("fetch", async () => {
      fetchCalled = true
      return new Response("", { status: 500 })
    })

    await expect(
      ensureCreate2Funded({
        tag: "alice",
        amount: "1",
        tokenDecimals: 6,
        getBalance: async () => 0n,
        config: makeConfig({ network: "testnet" }),
      }),
    ).rejects.toThrow(/no L1 depositor key/)
    expect(fetchCalled).toBe(false)
  })
})
