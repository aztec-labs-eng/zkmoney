// The gas limit of a relayed sweep follows the measurements of the relay gas tests: the token and
// whether the address has code for a deposit, and the keys a registration installs.
import { readFileSync } from "node:fs"
import { describe, expect, it } from "vitest"
import {
  MAINNET_CBBTC,
  MAINNET_DAI,
  MAINNET_USDC,
  MAINNET_USDT,
  MAINNET_WETH,
  NATIVE_ETH,
} from "./deposit_tokens.js"
import {
  MAINNET_STEAKUSDC,
  MAINNET_SUSDS,
  addPasskeyGasLimit,
  daiPayoutRelease,
  depositSweepGasLimit,
  plainPayoutRelease,
  registrationGasLimit,
  withdrawalGasLimit,
  type DaiPayout,
  type MeasuredRelease,
} from "./relay_gas.js"
import { RELAY_GAS_LIMITS as LIMITS } from "./relay_gas_limits.js"
import type { Address } from "viem"

const MAINNET = 1n
const SEPOLIA = 11155111n
const TEST_TOKEN: Address = "0x00000000000000000000000000000000000000aa"
const address = (token: { toString(): string }) => token.toString() as Address

/**
 * A constant of the registration gas test, which holds the limits to registrations with this
 * metadata.
 */
const measured = (name: string) => {
  const source = readFileSync(
    new URL("../solidity/test/relay/Registrations.t.sol", import.meta.url),
    "utf8",
  )
  const match = new RegExp(`uint256 internal constant ${name} = (\\d+);`).exec(source)
  if (!match) throw new Error(`Registrations.t.sol has no ${name}`)
  return Number(match[1])
}
const DEVICE = measured("DEVICE_METADATA_BYTES")
const LONGEST_DEVICE = measured("LONGEST_DEVICE_METADATA_BYTES")
const LONGEST_BACKUP = measured("LONGEST_BACKUP_METADATA_BYTES")

describe("depositSweepGasLimit", () => {
  it.each([
    ["DAI", address(MAINNET_DAI), LIMITS.DEPOSIT_SWEEP_DAI_FIRST, LIMITS.DEPOSIT_SWEEP_DAI_LATER],
    [
      "USDC",
      address(MAINNET_USDC),
      LIMITS.DEPOSIT_SWEEP_USDC_FIRST,
      LIMITS.DEPOSIT_SWEEP_USDC_LATER,
    ],
    [
      "USDT",
      address(MAINNET_USDT),
      LIMITS.DEPOSIT_SWEEP_USDT_FIRST,
      LIMITS.DEPOSIT_SWEEP_USDT_LATER,
    ],
    ["sUSDS", MAINNET_SUSDS, LIMITS.DEPOSIT_SWEEP_SUSDS_FIRST, LIMITS.DEPOSIT_SWEEP_SUSDS_LATER],
    [
      "steakUSDC",
      MAINNET_STEAKUSDC,
      LIMITS.DEPOSIT_SWEEP_STEAKUSDC_FIRST,
      LIMITS.DEPOSIT_SWEEP_STEAKUSDC_LATER,
    ],
    [
      "WETH",
      address(MAINNET_WETH),
      LIMITS.DEPOSIT_SWEEP_WETH_FIRST,
      LIMITS.DEPOSIT_SWEEP_WETH_LATER,
    ],
    ["ETH", address(NATIVE_ETH), LIMITS.DEPOSIT_SWEEP_ETH_FIRST, LIMITS.DEPOSIT_SWEEP_ETH_LATER],
  ])("gives a %s sweep its first and later limits", (_name, token, first, later) => {
    const sweep = { chainId: MAINNET, token, deployAndSweep: true }
    expect(depositSweepGasLimit({ ...sweep, deployed: false })).toBe(first)
    expect(depositSweepGasLimit({ ...sweep, deployed: true })).toBe(later)
  })

  it("gives a Multicall3 batch the limits of a factory without deployAndSweep", () => {
    const sweep = { chainId: MAINNET, token: address(MAINNET_USDT), deployAndSweep: false }
    expect(depositSweepGasLimit({ ...sweep, deployed: false })).toBe(
      LIMITS.OLD_FACTORY_SWEEP_USDT_FIRST,
    )
    expect(depositSweepGasLimit({ ...sweep, deployed: true })).toBe(
      LIMITS.OLD_FACTORY_SWEEP_USDT_LATER,
    )
  })

  it("matches a token whatever the case of its address", () => {
    const token = address(MAINNET_USDC).toLowerCase() as Address
    expect(
      depositSweepGasLimit({ chainId: MAINNET, token, deployed: true, deployAndSweep: true }),
    ).toBe(LIMITS.DEPOSIT_SWEEP_USDC_LATER)
  })

  it.each([
    [true, LIMITS.DEPOSIT_SWEEP_CAP],
    [false, LIMITS.OLD_FACTORY_SWEEP_CAP],
  ])("gives an unmeasured mainnet token the cap of its target", (deployAndSweep, cap) => {
    const sweep = { chainId: MAINNET, token: address(MAINNET_CBBTC), deployAndSweep }
    expect(depositSweepGasLimit({ ...sweep, deployed: false })).toBe(cap)
    expect(depositSweepGasLimit({ ...sweep, deployed: true })).toBe(cap)
  })

  it("gives the Portal's token on another chain DAI's limits", () => {
    const sweep = { chainId: SEPOLIA, token: TEST_TOKEN, deployAndSweep: true }
    expect(depositSweepGasLimit({ ...sweep, deployed: false })).toBe(LIMITS.DEPOSIT_SWEEP_DAI_FIRST)
    expect(depositSweepGasLimit({ ...sweep, deployed: true })).toBe(LIMITS.DEPOSIT_SWEEP_DAI_LATER)
  })
})

describe("registrationGasLimit", () => {
  const usdt = { chainId: MAINNET, token: address(MAINNET_USDT) }

  it.each([
    ["DAI", address(MAINNET_DAI), LIMITS.REGISTRATION_DAI],
    ["USDC", address(MAINNET_USDC), LIMITS.REGISTRATION_USDC],
    ["USDT", address(MAINNET_USDT), LIMITS.REGISTRATION_USDT],
  ])(
    "gives a %s registration with the measured device passkey its limit",
    (_name, token, limit) => {
      expect(registrationGasLimit({ chainId: MAINNET, token, keyMetadataBytes: [DEVICE] })).toBe(
        limit,
      )
    },
  )

  it("gives a shorter credential id the same limit", () => {
    expect(registrationGasLimit({ ...usdt, keyMetadataBytes: [16] })).toBe(LIMITS.REGISTRATION_USDT)
  })

  it.each([
    ["a device passkey one word longer than the measured one", [DEVICE + 1]],
    ["two short passkeys", [16, 16]],
    ["the longest device and backup passkeys", [LONGEST_DEVICE, LONGEST_BACKUP]],
  ])("gives %s the limit of the longest metadata", (_name, keyMetadataBytes) => {
    for (const token of [MAINNET_DAI, MAINNET_USDC, MAINNET_USDT]) {
      expect(
        registrationGasLimit({ chainId: MAINNET, token: address(token), keyMetadataBytes }),
      ).toBe(LIMITS.REGISTRATION_LONGEST_METADATA)
    }
  })

  it.each([
    ["metadata one word over the longest measured", [LONGEST_DEVICE, LONGEST_BACKUP + 32]],
    ["one key with more words than the longest two", [LONGEST_DEVICE + LONGEST_BACKUP + 64]],
    ["a third key", [16, 16, 16]],
  ])("gives %s the cap", (_name, keyMetadataBytes) => {
    expect(registrationGasLimit({ ...usdt, keyMetadataBytes })).toBe(LIMITS.REGISTRATION_CAP)
  })

  it("gives an unmeasured mainnet token the cap", () => {
    expect(
      registrationGasLimit({
        chainId: MAINNET,
        token: address(MAINNET_WETH),
        keyMetadataBytes: [DEVICE],
      }),
    ).toBe(LIMITS.REGISTRATION_CAP)
  })

  it("gives the fee token of another chain DAI's limit", () => {
    expect(
      registrationGasLimit({ chainId: SEPOLIA, token: TEST_TOKEN, keyMetadataBytes: [DEVICE] }),
    ).toBe(LIMITS.REGISTRATION_DAI)
  })
})

describe("addPasskeyGasLimit", () => {
  it.each([
    ["DAI", MAINNET, address(MAINNET_DAI), LIMITS.ADD_PASSKEY_DAI],
    ["USDC", MAINNET, address(MAINNET_USDC), LIMITS.ADD_PASSKEY_USDC],
    ["USDT", MAINNET, address(MAINNET_USDT), LIMITS.ADD_PASSKEY_USDT],
    ["an unmeasured mainnet token", MAINNET, address(MAINNET_WETH), LIMITS.ADD_PASSKEY_CAP],
    ["the fee token of another chain", SEPOLIA, TEST_TOKEN, LIMITS.ADD_PASSKEY_DAI],
  ])("gives an add paid in %s its limit", (_name, chainId, token, limit) => {
    expect(addPasskeyGasLimit({ chainId, token })).toBe(limit)
  })
})

describe("withdrawalGasLimit", () => {
  it.each<[MeasuredRelease | undefined, bigint]>([
    ["DAI", LIMITS.WITHDRAWAL_DAI],
    ["USDT_WITH_GAS", LIMITS.WITHDRAWAL_USDT_WITH_GAS],
    ["ETH_FROM_WETH", LIMITS.WITHDRAWAL_ETH_FROM_WETH],
    ["SAVINGS_EXIT", LIMITS.WITHDRAWAL_SAVINGS_EXIT],
    ["STEAKUSDC_ENTRY", LIMITS.WITHDRAWAL_STEAKUSDC_ENTRY],
    ["SWAP_STEAKUSDC_TO_SUSDS", LIMITS.WITHDRAWAL_SWAP_STEAKUSDC_TO_SUSDS],
    ["BRIDGE_OUT_USDC", LIMITS.WITHDRAWAL_BRIDGE_OUT_USDC],
    ["BRIDGE_OUT_USDT", LIMITS.WITHDRAWAL_BRIDGE_OUT_USDT],
    [undefined, LIMITS.WITHDRAWAL_CAP],
  ])("gives a %s release its measured limit, and an unmeasured one the cap", (release, limit) => {
    expect(withdrawalGasLimit(release)).toBe(limit)
  })

  it("keeps every measured limit within the cap", () => {
    const limits = Object.entries(LIMITS).filter(
      ([name]) => name.startsWith("WITHDRAWAL_") && name !== "WITHDRAWAL_CAP",
    )
    expect(limits.length).toBeGreaterThan(0)
    for (const [, limit] of limits) expect(limit).toBeLessThanOrEqual(LIMITS.WITHDRAWAL_CAP)
  })
})

describe("daiPayoutRelease", () => {
  it.each<[string, DaiPayout, MeasuredRelease]>([
    ["DAI", { coin: "DAI" }, "DAI"],
    ["USDC", { coin: "USDC" }, "USDC"],
    ["USDT and ETH for gas", { coin: "USDT", withGas: true }, "USDT_WITH_GAS"],
    ["ETH", { coin: "ETH" }, "ETH_FROM_DAI"],
    ["USDC on another chain", { coin: "USDC", bridged: true }, "BRIDGE_OUT_USDC"],
  ])("names the release of a DAI burn that pays out %s", (_name, payout, release) => {
    expect(daiPayoutRelease(payout)).toBe(release)
  })
})

describe("plainPayoutRelease", () => {
  it.each<[string, bigint, Address, MeasuredRelease | undefined]>([
    ["DAI on mainnet", MAINNET, address(MAINNET_DAI), "DAI"],
    ["an unmeasured token on mainnet", MAINNET, MAINNET_SUSDS, undefined],
    [
      "WETH on mainnet, which no plain payout was measured for",
      MAINNET,
      address(MAINNET_WETH),
      undefined,
    ],
    ["the Portal's token on another chain", SEPOLIA, TEST_TOKEN, "DAI"],
  ])("names the release of %s", (_name, chainId, token, release) => {
    expect(plainPayoutRelease({ chainId, token })).toBe(release)
  })
})
