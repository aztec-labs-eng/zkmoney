import { describe, expect, it } from "vitest"
import {
  vaultSignatureArg,
  splitCompactSignature,
} from "../../../src/services/card/vaultSignature.js"
import { packCardId, unpackCardId } from "../../../src/services/card/vaultViews.js"
import { splitAmount } from "../../../src/services/card/VaultService.js"
import { effectiveCaps, effectiveController } from "../../../src/services/card/vaultViews.js"

describe("Vault co-signature", () => {
  it("splits r and s into the 128-bit halves of the contract's Signature", () => {
    const r = (0x1234n << 128n) | 0x5678n
    const s = (0x9abcn << 128n) | 0xdef0n
    expect(vaultSignatureArg({ r, s })).toEqual({
      r_lo: 0x5678n,
      r_hi: 0x1234n,
      s_lo: 0xdef0n,
      s_hi: 0x9abcn,
    })
  })

  it("takes the decimal strings of the Card System and 0x hex", () => {
    expect(vaultSignatureArg({ r: "5", s: `0x${"00".repeat(31)}ff` })).toEqual({
      r_lo: 5n,
      r_hi: 0n,
      s_lo: 255n,
      s_hi: 0n,
    })
    expect(vaultSignatureArg({ r: (1n << 200n).toString(), s: "0" }).r_hi).toBe(1n << 72n)
  })

  it("refuses text that is not a number", () => {
    expect(() => vaultSignatureArg({ r: "ff", s: "0" })).toThrow()
  })

  it("refuses a part wider than 256 bits", () => {
    expect(() => vaultSignatureArg({ r: 1n << 256n, s: 0n })).toThrow()
  })

  it("splits a compact signature", () => {
    const r = "ab".repeat(32)
    const s = "cd".repeat(32)
    expect(splitCompactSignature(`${r}${s}`)).toEqual({ r: `0x${r}`, s: `0x${s}` })
    expect(() => splitCompactSignature("00")).toThrow()
  })
})

describe("card id fields", () => {
  it("round-trips an id through its two fields", () => {
    const id = "card_0123456789abcdef0123456789abcdef"
    const [lo, hi] = packCardId(id)
    expect(unpackCardId(lo, hi)).toBe(id)
  })

  it("packs as the Card System does: 31 bytes in each field, big-endian, zero padded", () => {
    const [lo, hi] = packCardId("a")
    expect(lo).toBe(0x61n << (30n * 8n))
    expect(hi).toBe(0n)
  })

  it("refuses an id of more than 62 bytes", () => {
    expect(() => packCardId("x".repeat(63))).toThrow()
  })
})

describe("splitAmount", () => {
  it("splits at the single-move cap", () => {
    expect(splitAmount(5200n, 2583n)).toEqual([2583n, 2583n, 34n])
    expect(splitAmount(10n, 2583n)).toEqual([10n])
    expect(splitAmount(2583n, 2583n)).toEqual([2583n])
  })

  it("refuses zero amounts and caps", () => {
    expect(() => splitAmount(0n, 5n)).toThrow()
    expect(() => splitAmount(5n, 0n)).toThrow()
  })
})

describe("pending changes", () => {
  const caps = {
    perTxn: 100n,
    perDay: 200n,
    pendingPerTxn: 300n,
    pendingPerDay: 400n,
    pendingFrom: 1000n,
  }

  it("applies pending caps only from their time", () => {
    expect(effectiveCaps(caps, 999n)).toEqual({ perTxn: 100n, perDay: 200n })
    expect(effectiveCaps(caps, 1000n)).toEqual({ perTxn: 300n, perDay: 400n })
    expect(effectiveCaps({ ...caps, pendingFrom: 0n }, 5000n)).toEqual({
      perTxn: 100n,
      perDay: 200n,
    })
  })

  it("keeps the old controller until the new one applies", () => {
    const view = { current: "old", pending: "new", pendingFrom: 50n } as never
    expect(effectiveController(view, 49n)).toBe("old")
    expect(effectiveController(view, 50n)).toBe("new")
  })
})
