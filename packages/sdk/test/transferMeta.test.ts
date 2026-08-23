import { describe, expect, it } from "vitest"
import { Fr } from "@aztec/aztec.js/fields"
import { TRANSFER_META_LEN } from "@obsidion/core/constants"
import {
  buildTransferMeta,
  buildTransferMetaForSend,
  decodeTransferMeta,
  truncateUtf8,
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

  it("caps the memo at TRANSFER_MEMO_MAX_BYTES by truncating, never throwing", () => {
    const max = "m".repeat(TRANSFER_MEMO_MAX_BYTES)
    expect(decodeTransferMeta(buildTransferMeta({ memo: max })).memo).toBe(max)
    expect(decodeTransferMeta(buildTransferMeta({ memo: max + "x" })).memo).toBe(max)
  })

  it("truncates an over-cap memo at a codepoint boundary", () => {
    // 123 ASCII bytes + one 3-byte codepoint straddling the cap: the whole codepoint is dropped.
    const memo = "a".repeat(TRANSFER_MEMO_MAX_BYTES - 1) + "✓"
    expect(decodeTransferMeta(buildTransferMeta({ memo })).memo).toBe(
      "a".repeat(TRANSFER_MEMO_MAX_BYTES - 1),
    )
  })

  it("truncateUtf8 keeps in-budget strings intact", () => {
    expect(truncateUtf8("héllo", 6)).toBe("héllo")
    expect(truncateUtf8("héllo", 5)).toBe("héll")
  })

  it("keeps the throw for an oversized tag lane", () => {
    expect(() => buildTransferMeta({ senderTag: "t".repeat(63) })).toThrow()
    const maxTag = "t".repeat(62)
    expect(decodeTransferMeta(buildTransferMeta({ senderTag: maxTag })).senderTag).toBe(maxTag)
  })

  it("round-trips content NUL bytes in full non-final chunks", () => {
    // A NUL at the start of a non-final 31-byte chunk must not be eaten as structural pad.
    const memo = "a".repeat(31) + "\0" + "b".repeat(30) + "c"
    expect(decodeTransferMeta(buildTransferMeta({ memo })).memo).toBe(memo)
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

  it("drops a legacy non-field request id without dropping sender attribution or memo", () => {
    expect(
      decodeTransferMeta(
        buildTransferMetaForSend({
          requestId: "req-123-abc",
          senderTag: "honk-goose",
          memo: "still pay",
        }),
      ),
    ).toEqual({ senderTag: "honk-goose", memo: "still pay" })
  })
})
