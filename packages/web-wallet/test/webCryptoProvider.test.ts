// @vitest-environment node
// Node env: `crypto.subtle` is native here, and node:crypto lets us prove the
// envelope is byte-compatible with mobile's MskDerivedCryptoProvider.
import { createCipheriv, createDecipheriv } from "node:crypto"
import { describe, expect, it } from "vitest"
import { WebCryptoProvider } from "../src/platform/storage/WebCryptoProvider"

const KEY = new Uint8Array(32).map((_, i) => i)
const fakeAuthService = { getDerivedKey: async (_domain: string) => KEY }

function nodeEncrypt(plaintext: string): string {
  const iv = new Uint8Array(12).fill(7)
  const cipher = createCipheriv("aes-256-gcm", KEY, iv)
  const ct = Buffer.concat([cipher.update(plaintext, "utf8"), cipher.final()])
  const tag = cipher.getAuthTag()
  return `${Buffer.from(iv).toString("hex")}:${ct.toString("hex")}:${tag.toString("hex")}`
}

function nodeDecrypt(envelope: string): string {
  const [ivHex, ctHex, tagHex] = envelope.split(":")
  const decipher = createDecipheriv("aes-256-gcm", KEY, Buffer.from(ivHex!, "hex"))
  decipher.setAuthTag(Buffer.from(tagHex!, "hex"))
  return Buffer.concat([decipher.update(Buffer.from(ctHex!, "hex")), decipher.final()]).toString(
    "utf8",
  )
}

describe("WebCryptoProvider", () => {
  it("round-trips", async () => {
    const provider = new WebCryptoProvider(fakeAuthService)
    const envelope = await provider.encrypt("hello zk.money")
    expect(envelope.split(":")).toHaveLength(3)
    expect(await provider.decrypt(envelope)).toBe("hello zk.money")
  })

  it("decrypts a node:crypto (mobile-format) envelope", async () => {
    const provider = new WebCryptoProvider(fakeAuthService)
    expect(await provider.decrypt(nodeEncrypt("written by mobile"))).toBe("written by mobile")
  })

  it("produces envelopes node:crypto (mobile) can decrypt", async () => {
    const provider = new WebCryptoProvider(fakeAuthService)
    expect(nodeDecrypt(await provider.encrypt("written by web"))).toBe("written by web")
  })

  it("throws on malformed envelopes", async () => {
    const provider = new WebCryptoProvider(fakeAuthService)
    await expect(provider.decrypt("not-an-envelope")).rejects.toThrow("malformed envelope")
    await expect(provider.decrypt("aa:bb:cc")).rejects.toThrow("bad iv length")
  })

  it("throws on a tampered ciphertext (auth failure)", async () => {
    const provider = new WebCryptoProvider(fakeAuthService)
    const envelope = await provider.encrypt("integrity matters")
    const [iv, ct, tag] = envelope.split(":") as [string, string, string]
    const flipped = (Number.parseInt(ct.slice(0, 2), 16) ^ 0xff).toString(16).padStart(2, "0")
    await expect(provider.decrypt(`${iv}:${flipped}${ct.slice(2)}:${tag}`)).rejects.toThrow()
  })

  it("rejects keys that are not 32 bytes", async () => {
    const provider = new WebCryptoProvider({ getDerivedKey: async () => new Uint8Array(16) })
    await expect(provider.encrypt("x")).rejects.toThrow("expected 32-byte key")
  })
})
