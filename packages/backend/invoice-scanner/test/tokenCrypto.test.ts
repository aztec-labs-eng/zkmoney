import { describe, expect, it } from "vitest"

import { openRefreshToken, sealRefreshToken } from "../src/auth/tokenCrypto.js"

const KEY = Buffer.alloc(32, 0x33)
const OTHER_KEY = Buffer.alloc(32, 0x44)

describe("refresh tokens at rest", () => {
  it("round-trips under the same key and tenant", () => {
    const sealed = sealRefreshToken(KEY, "acme", "1//refresh-token")
    expect(sealed).not.toContain("refresh-token")
    expect(openRefreshToken(KEY, "acme", sealed)).toBe("1//refresh-token")
  })

  it("gives a different ciphertext every time", () => {
    expect(sealRefreshToken(KEY, "acme", "rt")).not.toBe(sealRefreshToken(KEY, "acme", "rt"))
  })

  it("refuses a ciphertext moved to another tenant", () => {
    const sealed = sealRefreshToken(KEY, "acme", "rt")
    expect(() => openRefreshToken(KEY, "globex", sealed)).toThrow()
  })

  it("refuses the wrong key and a tampered body", () => {
    const sealed = sealRefreshToken(KEY, "acme", "rt")
    expect(() => openRefreshToken(OTHER_KEY, "acme", sealed)).toThrow()
    const tampered = `${sealed.slice(0, -2)}${sealed.endsWith("A") ? "B" : "A"}=`
    expect(() => openRefreshToken(KEY, "acme", tampered)).toThrow()
  })

  it("refuses an unversioned or truncated blob", () => {
    expect(() => openRefreshToken(KEY, "acme", "not-sealed")).toThrow(/version/)
    expect(() => openRefreshToken(KEY, "acme", "v1.AAAA")).toThrow(/truncated/)
  })
})
