import { decode as cborDecodeOf, encode as cborEncode } from "cbor-x"
import { describe, expect, it } from "vitest"
import { MAX_LINK_RECORD_BYTES, TRANSFER_MEMO_MAX_BYTES } from "@obsidion/sdk"
import {
  decodeSplit,
  encodeSplit,
  isAnyAmountRequest,
  isSplitRequest,
  MAX_SPLIT_NAME_BYTES,
  MAX_SPLIT_SHARES,
  type Split,
} from "../../src/core/split/splitCodec"

const rejected = expect.objectContaining({ code: "split.invalid" })
const TOKEN = { address: "0x" + "ab".repeat(32), decimals: 6, symbol: "USDC" }

const split = (over: Partial<Split> = {}): Split => ({
  createdAt: 1_800_000_000_000,
  note: "Dinner at Taberna",
  token: TOKEN,
  requester: { tag: "honktheg00se", address: "0x" + "cd".repeat(32) },
  mineAtomic: 31_000_000n,
  shares: [
    { payer: { tag: "ada" }, amountAtomic: 31_000_000n, state: "paid" },
    { payer: { name: "Sam" }, amountAtomic: 31_000_000n, state: "paidOutside" },
    { payer: { open: true }, amountAtomic: 31_000_000n, state: "owed" },
  ],
  payDetails: { seed: "0x" + "11".repeat(16), methods: [3, 1] },
  deposit: { address: "0x" + "ee".repeat(20), deployment: "0x12345678" },
  cancelled: false,
  ...over,
})

describe("splitCodec", () => {
  it("round-trips a split with each kind of payer, its pay details and its deposit address", () => {
    expect(decodeSplit(encodeSplit(split()))).toEqual(split())
  })

  it("round-trips the name the requester goes by", () => {
    const named = split({ requester: { tag: "honktheg00se", name: "Honk" } })
    expect(decodeSplit(encodeSplit(named))).toEqual(named)
  })

  it("round-trips a cancelled split with no note, no pin, no pay details and no address", () => {
    const bare = split({
      note: "",
      requester: { tag: "honktheg00se" },
      mineAtomic: 0n,
      payDetails: undefined,
      deposit: undefined,
      cancelled: true,
    })
    const { payDetails: _p, deposit: _d, ...expected } = bare
    expect(decodeSplit(encodeSplit(bare))).toEqual(expected)
  })

  // The people list is capped so the largest split still fits one sponsored publish.
  it("fits the largest split the form allows in one link record", () => {
    const largest = split({
      note: "n".repeat(TRANSFER_MEMO_MAX_BYTES),
      token: { address: TOKEN.address, decimals: 18, symbol: "X".repeat(12) },
      requester: {
        tag: "a".repeat(30),
        address: "0x" + "cd".repeat(32),
        name: "é".repeat(MAX_SPLIT_NAME_BYTES / 2),
      },
      mineAtomic: 2n ** 127n,
      shares: Array.from({ length: MAX_SPLIT_SHARES }, (_, i) => ({
        payer: i % 2 ? { tag: "b".repeat(30) } : { name: "é".repeat(MAX_SPLIT_NAME_BYTES / 2) },
        amountAtomic: 2n ** 127n,
        state: "paidOutside" as const,
      })),
      payDetails: {
        seed: "0x" + "11".repeat(16),
        methods: Array.from({ length: 16 }, (_, i) => 240 + i),
      },
    })
    expect(encodeSplit(largest).length).toBeLessThanOrEqual(MAX_LINK_RECORD_BYTES)
  })

  it("refuses no shares, too many, a share of nothing, a bad tag and an overlong name", () => {
    const share = split().shares[0]!
    for (const bad of [
      split({ shares: [] }),
      split({ shares: Array.from({ length: MAX_SPLIT_SHARES + 1 }, () => share) }),
      split({ shares: [{ ...share, amountAtomic: 0n }] }),
      split({ shares: [{ ...share, payer: { tag: "Ada" } }] }),
      split({ shares: [{ ...share, payer: { name: "x".repeat(MAX_SPLIT_NAME_BYTES + 1) } }] }),
      split({ requester: { tag: "@honk" } }),
      split({ requester: { tag: "honk", name: "x".repeat(MAX_SPLIT_NAME_BYTES + 1) } }),
      split({ note: "n".repeat(TRANSFER_MEMO_MAX_BYTES + 1) }),
    ]) {
      expect(() => encodeSplit(bad)).toThrow(rejected)
    }
  })

  it("round-trips a request for any amount: one open share of zero, with no part of its own", () => {
    const any = split({
      mineAtomic: 0n,
      shares: [{ payer: { open: true }, amountAtomic: 0n, state: "owed" }],
    })
    expect(isAnyAmountRequest(any)).toBe(true)
    expect(isSplitRequest(any)).toBe(true)
    expect(decodeSplit(encodeSplit(any))).toEqual(any)
    const set = { ...any, shares: [{ ...any.shares[0]!, amountAtomic: 5n }] }
    expect(isSplitRequest(set)).toBe(true)
    expect(isAnyAmountRequest(set)).toBe(false)
    expect(isSplitRequest({ ...set, mineAtomic: 1n })).toBe(false)
  })

  it("refuses a share of nothing beside the requester's own part or another share", () => {
    const open = { payer: { open: true }, amountAtomic: 0n, state: "owed" } as const
    for (const bad of [
      split({ mineAtomic: 1n, shares: [open] }),
      split({ mineAtomic: 0n, shares: [open, { ...open, amountAtomic: 1n }] }),
      split({ mineAtomic: 0n, shares: [{ ...open, payer: { tag: "ada" } }] }),
    ])
      expect(() => encodeSplit(bad)).toThrow(rejected)
  })

  it("rejects a malformed record", () => {
    const fields = () => [...(cborDecodeOf(encodeSplit(split())) as unknown[])]
    const variants: unknown[] = [
      [2, ...fields().slice(1)],
      fields().slice(0, 9),
      Object.assign(fields(), { 6: [] }),
      Object.assign(fields(), { 6: [[4, "", new Uint8Array([1]), 0]] }),
      Object.assign(fields(), { 6: [[1, "ada", new Uint8Array([0, 1]), 0]] }),
      Object.assign(fields(), { 6: [[3, "someone", new Uint8Array([1]), 0]] }),
      Object.assign(fields(), { 6: [[1, "ada", new Uint8Array([1]), 3]] }),
      Object.assign(fields(), { 9: "no" }),
      Object.assign(fields(), { 4: ["honk", null, ""] }),
      Object.assign(fields(), { 4: ["honk", null, "Honk", "extra"] }),
      "not a split",
    ]
    for (const value of variants)
      expect(() => decodeSplit(new Uint8Array(cborEncode(value)))).toThrow(rejected)
  })
})
