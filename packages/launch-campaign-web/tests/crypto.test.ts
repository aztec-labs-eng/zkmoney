import { describe, expect, it } from "vitest"
import { createLocalCrypto, LOCAL_CIPHERTEXT_PREFIX } from "../src/api/crypto"

describe("local crypto adapter (AES-256-GCM)", () => {
  it("round-trips and never emits the plaintext", async () => {
    const crypto = createLocalCrypto("some-secret-some-secret-some-secret-12")
    const ciphertext = await crypto.encrypt("hello tokens")
    expect(ciphertext.startsWith(LOCAL_CIPHERTEXT_PREFIX)).toBe(true)
    expect(ciphertext).not.toContain("hello tokens")
    expect(await crypto.decrypt(ciphertext)).toBe("hello tokens")
  })

  it("random IVs make repeat encryptions distinct", async () => {
    const crypto = createLocalCrypto("some-secret-some-secret-some-secret-12")
    expect(await crypto.encrypt("x")).not.toBe(await crypto.encrypt("x"))
  })

  it("rejects ciphertext from another key or scheme", async () => {
    const crypto = createLocalCrypto("some-secret-some-secret-some-secret-12")
    const other = createLocalCrypto("other-secret-other-secret-other-secret")
    const ciphertext = await crypto.encrypt("x")
    await expect(other.decrypt(ciphertext)).rejects.toThrow()
    await expect(crypto.decrypt("kms.v1.abcd")).rejects.toThrow(/not produced by/)
  })
})
