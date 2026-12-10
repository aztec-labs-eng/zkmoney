import { describe, expect, it } from "vitest"
import type { BridgeInRecord } from "../../../src/core/services/crossChain/types"
import {
  bridgeInLanding,
  bridgePaymentHold,
  FILL_SHOWN_MS,
} from "../../../src/engine/deposits/bridgeIns"

const PAYEE = "0x00000000000000000000000000000000000000aA"
const OTHER = "0x00000000000000000000000000000000000000bB"

const record = (id: string, over: Partial<BridgeInRecord> = {}): BridgeInRecord => ({
  id,
  originChainId: 8453,
  depositor: `0x${"a1".repeat(20)}`,
  recipient: PAYEE,
  symbol: "USDC",
  inputAmount: "20500000",
  outputAmount: "20000000000000000000",
  fee: "500000",
  inputDecimals: 6,
  outputSymbol: "DAI",
  outputDecimals: 18,
  status: "signing",
  startTime: 0,
  pays: { payee: "bob", requestId: "r" },
  ...over,
})

describe("a bridge payment's hold on the pay sheet", () => {
  it.each([
    ["signing before the hash comes back", record("a"), "a"],
    ["pending", record("a", { status: "pending" }), "a"],
    ["filled", record("a", { status: "filled" }), "a"],
    ["dropped at the prompt", record("a", { status: "failed" }), undefined],
    ["refunded", record("a", { status: "refunded" }), undefined],
    ["expired", record("a", { status: "expired" }), undefined],
    ["to another address", record("a", { recipient: OTHER }), undefined],
    ["into this wallet's own deposit", record("a", { pays: undefined }), undefined],
  ] as const)("a bridge-in %s", (_, saved, held) => {
    expect(bridgePaymentHold([saved], PAYEE.toLowerCase())).toBe(held)
  })

  it("names the newest payment, so paying again over it leaves a later one held", () => {
    expect(bridgePaymentHold([record("new"), record("old", { status: "filled" })], PAYEE)).toBe(
      "new",
    )
  })
})

describe("a bridge-in's hold on this wallet's own address", () => {
  const E18 = 10n ** 18n
  const NOW = 1_000_000
  const own = (over: Partial<BridgeInRecord> = {}) => record("a", { pays: undefined, ...over })
  // 20 USDC filled a minute ago.
  const filled = own({
    status: "filled",
    outputSymbol: "USDC",
    outputAmount: "20000000",
    outputDecimals: 6,
    endTime: NOW - 60_000,
  })

  it.each([
    ["signing before the hash comes back", [own()], 0n, NOW, true],
    ["on its way", [own({ status: "pending" })], 0n, NOW, true],
    ["on its way, past what the address shows", [own({ status: "pending" })], 20n * E18, NOW, true],
    ["filled, before the address shows it", [filled], 0n, NOW, true],
    ["filled, and the address shows it", [filled], 20n * E18, NOW, false],
    ["filled into what the address held", [filled], 25n * E18, NOW, false],
    ["filled, and still not shown once its time passed", [filled], 0n, NOW + FILL_SHOWN_MS, false],
    ["dropped at the prompt", [own({ status: "failed" })], 0n, NOW, false],
    ["refunded", [own({ status: "refunded" })], 0n, NOW, false],
    ["to another address", [own({ status: "pending", recipient: OTHER })], 0n, NOW, false],
    ["paying someone at the address", [record("a", { status: "pending" })], 0n, NOW, false],
  ] as const)("a bridge-in %s", (_, records, shown, now, held) => {
    expect(bridgeInLanding(records, PAYEE.toLowerCase(), shown, 18, now)).toBe(held)
  })

  it("holds until the address shows every fill, not just the latest", () => {
    const earlier = { ...filled, id: "b", endTime: NOW - 10 * FILL_SHOWN_MS }
    expect(bridgeInLanding([filled, earlier], PAYEE, 20n * E18, 18, NOW)).toBe(true)
    expect(bridgeInLanding([filled, earlier], PAYEE, 40n * E18, 18, NOW)).toBe(false)
  })
})
