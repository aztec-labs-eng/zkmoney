import { describe, expect, it } from "vitest"
import type { Hex } from "viem"
import type { BridgeInRecord } from "../../src/core/services/crossChain/types"
import {
  bridgeInPaying,
  bridgeInReported,
  createBridgeIns,
  decodeBridgeIns,
} from "../../src/engine/bridgeIns"
import { openDatabase } from "../../src/engine/database"
import { memoryBackend } from "../../src/engine/memoryBackend"

const PAID = `0x${"d1".repeat(20)}` as Hex
const bridged = (over: Partial<BridgeInRecord> = {}): BridgeInRecord => ({
  originTxHash: `0x${"b1".repeat(32)}`,
  originChainId: 8453,
  depositor: `0x${"a1".repeat(20)}`,
  recipient: PAID,
  symbol: "USDC",
  inputAmount: "20500000",
  outputAmount: "20000000000000000000",
  fee: "500000",
  status: "filled",
  startTime: 1,
  ...over,
})

describe("bridgeInPaying", () => {
  it("finds the bridge-in bridging to or that paid an address, whatever its case", () => {
    const filled = bridged()
    expect(bridgeInPaying([filled], PAID.toUpperCase())).toBe(filled)
    expect(bridgeInPaying([bridged({ recipient: PAID.toUpperCase() as Hex })], PAID)).toBeDefined()
    const pending = bridged({ status: "pending" })
    expect(bridgeInPaying([pending], PAID)).toBe(pending)
  })

  it("finds none for a returned bridge-in or another address", () => {
    for (const status of ["refunded", "expired"] as const)
      expect(bridgeInPaying([bridged({ status })], PAID)).toBeUndefined()
    expect(bridgeInPaying([bridged()], `0x${"e9".repeat(20)}`)).toBeUndefined()
    expect(bridgeInPaying([], PAID)).toBeUndefined()
  })

  it("passes over a returned one to the filled one for the same address", () => {
    const filled = bridged({ originTxHash: `0x${"b2".repeat(32)}` })
    expect(bridgeInPaying([bridged({ status: "refunded" }), filled], PAID)).toBe(filled)
  })
})

describe("bridgeInReported", () => {
  it("stamps the end once a pending bridge-in fills or comes back", () => {
    const pending = bridged({ status: "pending" })
    expect(bridgeInReported(pending, { status: "pending" }, 9)).toBeUndefined()
    expect(bridgeInReported(pending, { status: "refunded" }, 9)).toMatchObject({
      status: "refunded",
      endTime: 9,
    })
  })

  it("leaves an ended bridge-in as it is", () => {
    expect(bridgeInReported(bridged(), { status: "refunded" }, 9)).toBeUndefined()
  })
})

describe("decodeBridgeIns", () => {
  it("reads the records of the earlier blob, and none from a malformed one", () => {
    const record = bridged()
    expect(decodeBridgeIns(JSON.stringify({ [record.originTxHash]: record, junk: 1 }))).toEqual([
      record,
    ])
    expect(decodeBridgeIns("{not json")).toEqual([])
    expect(decodeBridgeIns("[]")).toEqual([])
    expect(decodeBridgeIns(null)).toEqual([])
  })
})

describe("createBridgeIns", () => {
  it("keeps a record's quote expiry across a reload and a revise", async () => {
    const backend = memoryBackend()
    const pending = bridged({ status: "pending", quoteExpiresAt: 1_700_000_060_000 })
    await createBridgeIns({ db: openDatabase(backend) }).create(pending)
    const store = createBridgeIns({ db: openDatabase(backend) })
    expect(await store.get(pending.originTxHash)).toEqual(pending)
    await store.revise(pending.originTxHash, { ...pending, nonce: 3 })
    expect((await store.get(pending.originTxHash))?.quoteExpiresAt).toBe(1_700_000_060_000)
  })
})
