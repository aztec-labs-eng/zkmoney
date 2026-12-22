import { describe, expect, it } from "vitest"
import type { Hex } from "viem"
import {
  decodeWithdrawalMemo,
  encodeWithdrawalMemo,
  type BurnMemo,
} from "../../../src/services/withdrawal/withdrawalMemo.js"

const NONCE = `0x${"9a".repeat(32)}` as Hex

const hex = (s: string) => [...Buffer.from(s.slice(2), "hex")]
const entry = (type: number, value: number[]) => [type, value.length, ...value]
const decode = (bytes: number[]) => decodeWithdrawalMemo(Buffer.from(bytes))

/** Every kind with the tag burns on chain carry it under, written out so a renumbering fails here. */
const KINDS = [
  ["vaultMove", 0x10],
  ["executorBridge", 0x12],
  ["executorSwap", 0x13],
  ["executorUnwrap", 0x14],
  ["executorPayout", 0x15],
] as const

describe("withdrawalMemo", () => {
  it.each(KINDS)("round-trips the nonce of %s, alone", (kind, tag) => {
    const memoOf = (nonce: Hex) => encodeWithdrawalMemo({ [kind]: { nonce } } as BurnMemo)
    const memo = memoOf(NONCE)
    expect([...memo]).toEqual([0x01, ...entry(tag, hex(NONCE))])
    expect(decodeWithdrawalMemo(memo)).toEqual({ [kind]: { nonce: NONCE } })
    for (const [, other] of KINDS.filter(([, type]) => type !== tag)) {
      // Another kind beside it leaves neither, whether its value is a nonce or not.
      for (const value of [hex(NONCE), [], [1, 2]]) {
        expect(decode([...memo, ...entry(other, value)])).toEqual({})
        expect(decode([0x01, ...entry(other, value), ...memo.subarray(1)])).toEqual({})
      }
    }
    expect(() => memoOf("0xaa")).toThrow(`${kind} nonce`)
  })

  it("decodes an empty or unversioned memo as nothing", () => {
    expect(decode([])).toEqual({})
    expect(decode([0x01])).toEqual({})
    expect(decode([0x02, ...entry(0x10, hex(NONCE))])).toEqual({})
  })

  it("decodes a malformed nonce as nothing, and keeps the first of two", () => {
    for (const nonce of [[], Array(31).fill(0xaa), Array(33).fill(0xaa)]) {
      expect(decode([0x01, ...entry(0x10, nonce)])).toEqual({})
    }
    const bytes = [0x01, ...entry(0x10, hex(NONCE))]
    expect(decode(bytes.slice(0, -1))).toEqual({})
    const twice = [...bytes, ...entry(0x10, Array(32).fill(0xbb))]
    expect(decode(twice)).toEqual({ vaultMove: { nonce: NONCE } })
  })

  it("skips the entries an older burn's memo carries", () => {
    const older = [...entry(0x03, Array(20).fill(0xfa)), ...entry(0x11, hex(NONCE))]
    expect(decode([0x01, ...older])).toEqual({})
    expect(decode([0x01, ...older, ...entry(0x13, hex(NONCE))])).toEqual({
      executorSwap: { nonce: NONCE },
    })
  })
})
