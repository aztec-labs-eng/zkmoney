import { describe, expect, it } from "vitest"
import type { BridgeInRecord, SipaDeposit } from "@obsidion/front-core/headless"
import { bridgeInNet, depositNet } from "../../../src/flows/deposit/arrivingNet"

const E15 = 10n ** 15n
const WETH = "0xC02aaA39b223FE8D0A0e5C4F27eAD9083C756Cc2"
const NATIVE = "0xEeeeeEeeeEeEeeEeEeEeeEEEeeeeEeeeeeeeEEeE"
const USDC = "0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48"
const DAI = "0x6B175474E89094C44Da98b954EedeAC495271d0F"

const GROSS = 99_800n * 10n ** 12n
const FEE = 270n * 10n ** 12n

const deposit = (over: Partial<SipaDeposit> = {}): SipaDeposit =>
  ({
    sipaAddress: "0x00000000000000000000000000000000000000bb",
    phase: "sweeping",
    amountAtomic: String(GROSS),
    tokenAddress: NATIVE,
    rowToken: WETH,
    tokenDecimals: 18,
    startTime: 0,
    ...over,
  } as SipaDeposit)

const bridgeIn = (over: Partial<BridgeInRecord> = {}): BridgeInRecord =>
  ({
    status: "filled",
    recipient: "0x00000000000000000000000000000000000000bb",
    outputToken: WETH,
    outputSymbol: "WETH",
    outputAmount: String((998n * 100n * E15) / 1000n),
    outputDecimals: 18,
    ...over,
  } as BridgeInRecord)

describe("depositNet", () => {
  it("is the stored net, else the gross less the stored fee", () => {
    expect(depositNet(deposit({ netAmount: "5", fee: "1" }))).toBe(5n)
    expect(depositNet(deposit({ fee: String(FEE) }))).toBe(GROSS - FEE)
  })

  it.each([
    ["native ether the address wraps", deposit()],
    ["a coin that settles as itself", deposit({ tokenAddress: DAI, rowToken: undefined })],
  ])("is unknown with no fee stored, for %s", (_, record) => {
    expect(depositNet(record)).toBe("unknown")
  })

  it.each([
    [
      "a coin the sweep swaps, whose fee only the sweep can say",
      deposit({ tokenAddress: USDC, rowToken: DAI }),
    ],
    ["an address not yet funded", deposit({ amountAtomic: "0" })],
  ])("names no net for %s", (_, record) => {
    expect(depositNet(record)).toBeUndefined()
  })
})

describe("bridgeInNet", () => {
  it("is the fill less the fee its review quoted, never below zero", () => {
    expect(bridgeInNet(bridgeIn({ sweepFee: String(FEE) }), undefined)).toBe(GROSS - FEE)
    expect(bridgeInNet(bridgeIn({ sweepFee: String(GROSS * 2n) }), undefined)).toBe(0n)
  })

  it("is unknown for ether with no quoted fee, as a record rebuilt from its fill has", () => {
    expect(bridgeInNet(bridgeIn(), undefined)).toBe("unknown")
    expect(bridgeInNet(bridgeIn({ status: "pending" }), undefined)).toBe("unknown")
  })

  it("is its funded deposit's net once the address is funded, off the quoted fee until the scan stores one", () => {
    const quoted = bridgeIn({ sweepFee: String(FEE) })
    expect(bridgeInNet(quoted, deposit({ netAmount: "7", fee: "1" }))).toBe(7n)
    expect(bridgeInNet(quoted, deposit())).toBe(GROSS - FEE)
    expect(bridgeInNet(bridgeIn(), deposit())).toBe("unknown")
    expect(bridgeInNet(quoted, deposit({ amountAtomic: "0" }))).toBe(GROSS - FEE)
  })

  it("names no net for a dollar coin the sweep swaps, even once its address stores a fee", () => {
    const usdc = bridgeIn({ outputToken: USDC, outputSymbol: "USDC", outputDecimals: 6 })
    const swept = deposit({ tokenAddress: USDC, rowToken: DAI, tokenDecimals: 6, fee: "1" })
    expect(bridgeInNet(usdc, swept)).toBeUndefined()
    expect(bridgeInNet(usdc, { ...swept, netAmount: "5" })).toBeUndefined()
  })

  it.each([
    ["a dollar coin the sweep swaps", bridgeIn({ outputToken: USDC, outputSymbol: "USDC" })],
    ["a payment", bridgeIn({ pays: { payee: "ada" } as never, sweepFee: String(FEE) })],
    ["a refunded one", bridgeIn({ status: "refunded", sweepFee: String(FEE) })],
  ])("names no net for %s", (_, record) => {
    expect(bridgeInNet(record, undefined)).toBeUndefined()
  })
})
