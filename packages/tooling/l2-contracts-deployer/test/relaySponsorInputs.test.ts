import { describe, expect, it } from "vitest"
import { Network } from "@obsidion/core/constants"
import {
  TESTNET_RELAY_DEFAULTS,
  assertRelayVault,
  resolveRelaySponsorInputs,
} from "../src/relay/relaySponsorInputs.js"

const LEDGER = `0x${"1a".repeat(32)}`
const VAULT = `0x${"2b".repeat(20)}`
const EXECUTOR = `0x${"3c".repeat(20)}`
const relay = { RELAY_LEDGER: LEDGER, RELAY_VAULT: VAULT, RELAY_EXECUTOR: EXECUTOR }

describe("resolveRelaySponsorInputs", () => {
  it("deploys no sponsor without RELAY_LEDGER", () => {
    expect(resolveRelaySponsorInputs(Network.TESTNET, {})).toBeUndefined()
  })

  it("caps a testnet relay tip at half the allowance, which lowers no tip the allowance can pay", () => {
    expect(TESTNET_RELAY_DEFAULTS.maxRelayTip).toBe(50n * 10n ** 18n)
    expect(TESTNET_RELAY_DEFAULTS.maxRelayTip * 2n).toBeGreaterThanOrEqual(
      TESTNET_RELAY_DEFAULTS.allowance,
    )
  })

  it.each(["RELAY_VAULT", "RELAY_SPONSOR_ALLOWANCE", "RELAY_SPONSOR_OPEN_TARGETS"])(
    "refuses %s without RELAY_LEDGER",
    (name) => {
      expect(() => resolveRelaySponsorInputs(Network.TESTNET, { [name]: "1" })).toThrow(
        `${name} set without RELAY_LEDGER`,
      )
    },
  )

  it("takes the testnet defaults", () => {
    expect(resolveRelaySponsorInputs(Network.TESTNET, relay)).toEqual({
      ledger: LEDGER,
      vault: VAULT,
      executor: EXECUTOR,
      ...TESTNET_RELAY_DEFAULTS,
      openTargets: [],
    })
  })

  it("takes every value from the environment", () => {
    const admin = `0x${"0d".repeat(32)}`
    const exitAdapter = `0x${"5e".repeat(20)}`
    expect(
      resolveRelaySponsorInputs(Network.MAINNET, {
        ...relay,
        RELAY_SPONSOR_ADMIN: admin,
        RELAY_SPONSOR_ALLOWANCE: "7",
        RELAY_SPONSOR_REFILL_PERIOD: "0",
        RELAY_SPONSOR_MAX_RELAY_TIP: "3",
        RELAY_SPONSOR_MAX_LATENCY_TIP: "2",
        RELAY_EXIT_ADAPTER: exitAdapter,
        RELAY_SPONSOR_OPEN_TARGETS: "entryPoint, entryPoint",
      }),
    ).toEqual({
      ledger: LEDGER,
      vault: VAULT,
      executor: EXECUTOR,
      admin,
      allowance: 7n,
      refillPeriod: 0n,
      maxRelayTip: 3n,
      maxLatencyTip: 2n,
      exitAdapter,
      openTargets: ["entryPoint"],
    })
  })

  it("has no mainnet defaults", () => {
    expect(() => resolveRelaySponsorInputs(Network.MAINNET, relay)).toThrow(
      "RELAY_SPONSOR_ALLOWANCE is required on mainnet",
    )
  })

  it.each([
    [{ RELAY_VAULT: undefined }, "RELAY_VAULT must be a non-zero L1 address"],
    [{ RELAY_EXECUTOR: `0x${"0".repeat(40)}` }, "RELAY_EXECUTOR must be a non-zero L1 address"],
    [{ RELAY_LEDGER: VAULT }, "RELAY_LEDGER must be a non-zero L2 address"],
    [{ RELAY_SPONSOR_ADMIN: VAULT }, "RELAY_SPONSOR_ADMIN must be a non-zero L2 address"],
    [{ RELAY_SPONSOR_ALLOWANCE: "1e18" }, "RELAY_SPONSOR_ALLOWANCE must be a decimal integer"],
    [
      { RELAY_SPONSOR_REFILL_PERIOD: (2n ** 64n).toString() },
      "RELAY_SPONSOR_REFILL_PERIOD must be a decimal integer",
    ],
    [{ RELAY_SPONSOR_OPEN_TARGETS: "multicall3" }, "RELAY_SPONSOR_OPEN_TARGETS names multicall3"],
  ])("refuses %o", (override, message) => {
    expect(() => resolveRelaySponsorInputs(Network.TESTNET, { ...relay, ...override })).toThrow(
      message,
    )
  })
})

describe("assertRelayVault", () => {
  const inputs = { ledger: LEDGER, vault: VAULT, executor: EXECUTOR }
  const l1 = (vault: { LEDGER: string; EXECUTOR: string }, chainId = 11155111) => ({
    getChainId: async () => chainId,
    readContract: (async ({ functionName }: { functionName: "LEDGER" | "EXECUTOR" }) =>
      vault[functionName]) as never,
  })

  it("accepts the vault of the ledger and the executor, in any letter case", async () => {
    await assertRelayVault(
      l1({ LEDGER: LEDGER.toUpperCase().replace("0X", "0x"), EXECUTOR }),
      inputs,
      11155111,
    )
  })

  it.each([
    [{ LEDGER: `0x${"9".repeat(64)}`, EXECUTOR }, 11155111, "not RELAY_LEDGER"],
    [{ LEDGER, EXECUTOR: `0x${"9".repeat(40)}` }, 11155111, "not RELAY_EXECUTOR"],
    [{ LEDGER, EXECUTOR }, 1, "the L1 RPC serves chain 1"],
  ])("refuses a vault that reads %o on chain %i", async (vault, chainId, message) => {
    await expect(assertRelayVault(l1(vault, chainId), inputs, 11155111)).rejects.toThrow(message)
  })
})
