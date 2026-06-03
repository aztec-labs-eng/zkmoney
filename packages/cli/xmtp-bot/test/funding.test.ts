import { describe, expect, test } from "vitest"

import { resolveConfig } from "../src/config.ts"
import { fundViaBridge, type FundViaBridgeOptions } from "../src/funding.ts"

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

// These cases all short-circuit before the first L1/PXE call, so they only read
// `amount`/`tokenDecimals`/`getBalance`/`config`. The remaining required opts
// (wallet/account/bridgeContract/teeSigner/feePaymentMethod) are never touched,
// so we cast a partial to keep the test offline.
function run(
  opts: Pick<FundViaBridgeOptions, "amount" | "tokenDecimals" | "getBalance" | "config">,
) {
  return fundViaBridge(opts as unknown as FundViaBridgeOptions)
}

describe("fundViaBridge (pre-flight)", () => {
  test("returns immediately when the bot already has enough private balance", async () => {
    const result = await run({
      amount: "1",
      tokenDecimals: 6,
      getBalance: async () => 1_000_000n,
      config: makeConfig(),
    })

    expect(result.funded).toBe(false)
    expect(result.balance).toBe(1_000_000n)
  })

  test("rejects amounts below one atomic unit", async () => {
    await expect(
      run({
        amount: "0.0000001",
        tokenDecimals: 6,
        getBalance: async () => 0n,
        config: makeConfig(),
      }),
    ).rejects.toThrow(/at least one atomic unit/)
  })

  test("requires PORTAL_ADDRESS when a top-up is needed", async () => {
    await expect(
      run({
        amount: "1",
        tokenDecimals: 6,
        getBalance: async () => 0n,
        config: makeConfig(),
      }),
    ).rejects.toThrow(/PORTAL_ADDRESS/)
  })

  test("requires an L1 depositor key once the portal is configured", async () => {
    await expect(
      run({
        amount: "1",
        tokenDecimals: 6,
        getBalance: async () => 0n,
        config: makeConfig({ network: "testnet", portalAddress: `0x${"11".repeat(20)}` }),
      }),
    ).rejects.toThrow(/no L1 depositor key/)
  })
})
