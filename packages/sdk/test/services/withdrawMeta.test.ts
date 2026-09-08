import { describe, expect, it } from "vitest"
import { Fr } from "@aztec/aztec.js/fields"
import { WITHDRAW_META_LEN } from "@obsidion/core/constants"
import { getAddress } from "viem"
import {
  buildWithdrawMeta,
  decodeWithdrawMeta,
  emptyWithdrawMeta,
  type SwapWithdrawMeta,
} from "../../src/services/withdrawMeta.js"

const RECIPIENT = "0x1111111111111111111111111111111111111111"
const FACTORY = getAddress("0xfafafafafafafafafafafafafafafafafafafafa")
const DAI = 10n ** 18n

const swap: SwapWithdrawMeta = {
  kind: "swap",
  recipient: RECIPIENT,
  output: "USDT",
  nonceIndex: 7n,
  factory: FACTORY,
  relayerTip: 5n * DAI,
}

describe("withdrawMeta", () => {
  it("a direct withdrawal is all-zero and decodes to direct", () => {
    const meta = buildWithdrawMeta({ kind: "direct" })
    expect(meta).toHaveLength(WITHDRAW_META_LEN)
    expect(meta.every((f) => f.isZero())).toBe(true)
    expect(decodeWithdrawMeta(meta)).toEqual({ kind: "direct" })
    expect(decodeWithdrawMeta(emptyWithdrawMeta())).toEqual({ kind: "direct" })
    expect(decodeWithdrawMeta(undefined)).toEqual({ kind: "direct" })
  })

  it("a swap round-trips with checksummed addresses", () => {
    const meta = buildWithdrawMeta(swap)
    expect(meta).toHaveLength(WITHDRAW_META_LEN)
    expect(decodeWithdrawMeta(meta)).toEqual(swap)
    expect(decodeWithdrawMeta(meta.map((f) => f.toBigInt()))).toEqual(swap)
  })

  it("rejects an index or tip the entry cannot carry", () => {
    expect(() => buildWithdrawMeta({ ...swap, nonceIndex: 1n << 32n })).toThrow(/nonce index/)
    expect(() => buildWithdrawMeta({ ...swap, relayerTip: DAI / 2n })).toThrow(/whole DAI/)
    expect(() => buildWithdrawMeta({ ...swap, relayerTip: (1n << 16n) * DAI })).toThrow(/whole DAI/)
  })

  it("decoding is total: garbage, wrong version, unknown route and short input all read as direct", () => {
    const garbage = Array.from({ length: WITHDRAW_META_LEN }, () => Fr.random())
    expect(decodeWithdrawMeta(garbage).kind).toBe("direct")
    const meta = buildWithdrawMeta(swap)
    const badVersion = [new Fr(meta[0]!.toBigInt() ^ (1n << 240n)), ...meta.slice(1)]
    expect(decodeWithdrawMeta(badVersion)).toEqual({ kind: "direct" })
    // route byte sits at offset 3 + 20 = 23 of field 0 (byte 24 of the 31-byte lane, from the top)
    const routeBit = 1n << BigInt(8 * (31 - 24))
    const badRoute = [new Fr(meta[0]!.toBigInt() + 7n * routeBit), ...meta.slice(1)]
    expect(decodeWithdrawMeta(badRoute)).toEqual({ kind: "direct" })
    expect(decodeWithdrawMeta(meta.slice(0, 2))).toEqual({ kind: "direct" })
  })
})
