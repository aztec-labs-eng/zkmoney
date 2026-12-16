import { bytesToHex } from "@noble/hashes/utils"
import { describe, expect, it } from "vitest"
import {
  RECORD_MESSAGE_BYTES,
  cosignDigest,
  encodeCardRecord,
  providerHash,
  recordDigest,
  type CardRecord,
} from "../../../src/engine/card/record"

// Vectors computed with Python's hashlib, not with this code.
const CARD = 0x2d8df806d7ba398e8d3f598c0f7b87f6c2df3c93c3e0098f97e9a7ce34ec9en
const TXN = 0x29ba9ffab230c9f54dca3883883f29518f3c639fd98ae76094354b654ba438n
const RECORD: CardRecord = {
  version: 1,
  card: CARD,
  txn: TXN,
  authTime: 1700000000n,
  debited: 5_000_000_000_000_000_000n,
  credited: 1_000_000_000_000_000_000n,
  revision: 1700000100n,
}

describe("providerHash", () => {
  it("keeps the low 248 bits of sha256 of provider:id", () => {
    expect(providerHash("sim", "card_1")).toBe(CARD)
    expect(providerHash("sim", "txn_9")).toBe(TXN)
  })
})

describe("record encoding", () => {
  it("lays out 113 bytes: card, txn, times, totals, version", () => {
    const bytes = encodeCardRecord(RECORD)
    expect(bytes.length).toBe(RECORD_MESSAGE_BYTES)
    expect(bytesToHex(bytes)).toBe(
      "002d8df806d7ba398e8d3f598c0f7b87f6c2df3c93c3e0098f97e9a7ce34ec9e" +
        "0029ba9ffab230c9f54dca3883883f29518f3c639fd98ae76094354b654ba438" +
        "000000006553f100" +
        "00000000000000004563918244f40000" +
        "00000000000000000de0b6b3a7640000" +
        "000000006553f164" +
        "01",
    )
  })

  it("hashes the bytes with sha256", () => {
    expect(bytesToHex(recordDigest(RECORD))).toBe(
      "d3b6b603da46d7bde791e38b3a9b9bbd86fd95ba7737aea3cd1fa1de2cbdcfee",
    )
  })

  it("refuses a total that does not fit 128 bits", () => {
    expect(() => encodeCardRecord({ ...RECORD, debited: 1n << 128n })).toThrow()
  })

  it("refuses a card hash wider than 248 bits", () => {
    expect(() => encodeCardRecord({ ...RECORD, card: 1n << 248n })).toThrow()
  })
})

describe("co-signature digest", () => {
  const vault = 0x1234567890abcdefn

  it("covers a withdrawal", () => {
    const digest = cosignDigest({
      vault,
      action: "withdraw",
      arg: 0n,
      arg2: 0n,
      amount: 25_000_000_000_000_000_000n,
      nonce: 77n,
      expiry: 1700000200n,
    })
    expect(bytesToHex(digest)).toBe(
      "62adac675d203a42af6a2e45b979933b3199a601f8f0aa85ff006b7d63b6e238",
    )
  })

  it("covers a card addition and the card it retires", () => {
    const digest = cosignDigest({
      vault,
      action: "addCard",
      arg: CARD,
      arg2: 0xabcn,
      amount: 0n,
      nonce: 78n,
      expiry: 1700000200n,
    })
    expect(bytesToHex(digest)).toBe(
      "a3c876661b20dc00e50dbcd770c6a55e10948b8e2e94a2bafe6c5501d875ac01",
    )
  })

  it("changes with the action, so a withdrawal signature cannot add a card", () => {
    const base = { vault, arg: 0n, arg2: 0n, amount: 0n, nonce: 1n, expiry: 2n }
    expect(cosignDigest({ ...base, action: "withdraw" })).not.toEqual(
      cosignDigest({ ...base, action: "addCard" }),
    )
  })
})
