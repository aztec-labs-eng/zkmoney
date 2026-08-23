import { describe, expect, it } from "vitest"
import { Fr } from "@aztec/aztec.js/fields"
import { TRANSFER_META_LEN } from "@obsidion/core/constants"
import {
  buildTransferMeta,
  decodeTransferMeta,
  TRANSFER_MEMO_MAX_BYTES,
} from "../src/services/transferMeta.js"

describe("transferMeta", () => {
  it("round-trips request id, tag and memo", () => {
    const requestId = Fr.random().toString()
    const meta = buildTransferMeta({ requestId, senderTag: "honk-goose", memo: "lunch ✓" })
    expect(meta).toHaveLength(TRANSFER_META_LEN)
    expect(decodeTransferMeta(meta)).toEqual({
      requestId: requestId.toLowerCase(),
      senderTag: "honk-goose",
      memo: "lunch ✓",
    })
    expect(decodeTransferMeta(meta.map((f) => f.toBigInt()))).toEqual(decodeTransferMeta(meta))
  })

  it("packs a 32-char tag across two slots and a 31-char tag in one", () => {
    const long = "a".repeat(32)
    const meta = buildTransferMeta({ senderTag: long })
    expect(meta[2]!.isZero()).toBe(false)
    expect(decodeTransferMeta(meta).senderTag).toBe(long)
    const short = buildTransferMeta({ senderTag: "b".repeat(31) })
    expect(short[2]!.isZero()).toBe(true)
    expect(decodeTransferMeta(short).senderTag).toBe("b".repeat(31))
  })

  it("caps the memo at TRANSFER_MEMO_MAX_BYTES", () => {
    const max = "m".repeat(TRANSFER_MEMO_MAX_BYTES)
    expect(decodeTransferMeta(buildTransferMeta({ memo: max })).memo).toBe(max)
    expect(() => buildTransferMeta({ memo: max + "x" })).toThrow()
  })

  it("reads absent fields as undefined and never throws on junk", () => {
    expect(decodeTransferMeta(new Array(TRANSFER_META_LEN).fill(0n))).toEqual({})
    expect(decodeTransferMeta(undefined)).toEqual({})
    const junk = buildTransferMeta({})
    junk[1] = Fr.random()
    junk[3] = Fr.random()
    expect(decodeTransferMeta(junk).senderTag).toBeUndefined()
  })

  it("rejects a non-field request id", () => {
    expect(() => buildTransferMeta({ requestId: "req-123-abc" })).toThrow()
  })
})
