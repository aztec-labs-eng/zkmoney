import { describe, expect, it } from "vitest"
import { encode as cborEncode } from "cbor-x"
import { MAX_LINK_RECORD_BYTES } from "@obsidion/sdk"
import {
  decodeSplit,
  encodeSplit,
  MAX_SPLIT_NAME,
  MAX_SPLIT_SHARES,
  SplitDecodeError,
  SplitEncodeError,
  type Split,
} from "../../src/core/split/splitCodec"

const token = { address: `0x${"ab".repeat(32)}`, decimals: 18, symbol: "USDC" }

const dinner: Split = {
  createdAt: 1_700_000_000_000,
  note: "Dinner at Lisa's",
  mineAtomic: 25_000_000_000_000_000_000n,
  shares: [
    { payer: { tag: "priya" }, amountAtomic: 25_000_000_000_000_000_000n, paidOutside: false },
    { payer: { name: "Alex Smith" }, amountAtomic: 1n, paidOutside: true },
  ],
  ways: [1, 3],
  token,
}

describe("split codec", () => {
  it("reads back what it writes", () => {
    expect(decodeSplit(encodeSplit(dinner))).toEqual(dinner)
  })

  it("keeps the time to the second", () => {
    expect(decodeSplit(encodeSplit({ ...dinner, createdAt: 1_700_000_000_999 })).createdAt).toBe(
      1_700_000_000_000,
    )
  })

  it("fits the most shares with the longest names in one record", () => {
    const full: Split = {
      ...dinner,
      note: "x".repeat(64),
      shares: Array.from({ length: MAX_SPLIT_SHARES }, () => ({
        payer: { name: "n".repeat(MAX_SPLIT_NAME) },
        amountAtomic: 10n ** 30n,
        paidOutside: false,
      })),
    }
    expect(encodeSplit(full).length).toBeLessThanOrEqual(MAX_LINK_RECORD_BYTES)
  })

  it("refuses a split it could not read back", () => {
    const refused: Partial<Split>[] = [
      { shares: [] },
      { shares: [{ ...dinner.shares[0]!, amountAtomic: 0n }] },
      { shares: [{ ...dinner.shares[0]!, payer: { tag: "Not A Tag" } }] },
      { shares: [{ ...dinner.shares[0]!, payer: { name: " " } }] },
      { mineAtomic: -1n },
      { ways: [0] },
      { token: { ...token, address: "0x1234" } },
      { token: { ...token, symbol: "" } },
    ]
    for (const change of refused) {
      expect(() => encodeSplit({ ...dinner, ...change })).toThrow(SplitEncodeError)
    }
  })

  it("rejects a record with a wrong-typed or missing field", () => {
    const fields = cborEncode([
      1,
      1_700_000_000,
      "",
      new Uint8Array(),
      [[1, "priya", new Uint8Array([1]), false]],
      [],
      [new Uint8Array(32), 6, "USDC"],
    ]) as Uint8Array
    expect(decodeSplit(new Uint8Array(fields)).shares[0]?.payer).toEqual({ tag: "priya" })
    const broken = [
      [2, 1_700_000_000, "", new Uint8Array(), [[1, "priya", new Uint8Array([1]), false]], [], []],
      [1, 1_700_000_000, "", new Uint8Array(), [[3, "priya", new Uint8Array([1]), false]], [], []],
      [1, 1_700_000_000, "", new Uint8Array(), [[1, "priya", new Uint8Array(), false]], [], []],
      [1, 1_700_000_000, "", new Uint8Array(), [], [], [new Uint8Array(32), 6, "USDC"]],
      [1, 1_700_000_000, "", new Uint8Array(), [[1, "priya", new Uint8Array([1]), false]], []],
    ]
    for (const record of broken) {
      expect(() => decodeSplit(new Uint8Array(cborEncode(record) as Uint8Array))).toThrow(
        SplitDecodeError,
      )
    }
    expect(() => decodeSplit(new Uint8Array([0xff]))).toThrow(SplitDecodeError)
  })
})
