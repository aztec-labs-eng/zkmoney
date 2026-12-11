import { readFileSync } from "node:fs"
import { join } from "node:path"
import { ed25519 } from "@noble/curves/ed25519"
import { describe, expect, it } from "vitest"
import {
  bindingDigest,
  CARD_CHALLENGE_LABEL,
  cardAuthKey,
  cardAuthSeed,
  rotationDigest,
  signCardChallenge,
} from "../../src/card/cardAuth.js"
import { fromBase64Url, toBase64Url } from "../../src/card/cardAuth.js"
import { vaultSecrets } from "../../src/card/vaultKeys.js"

// Computed with Python hashlib and cryptography in zkmoney-card (packages/user-gateway/test/vectors/binding.json).
const vector = JSON.parse(readFileSync(join(import.meta.dirname, "binding.json"), "utf8"))
const hex = (bytes: Uint8Array) => Buffer.from(bytes).toString("hex")
const unhex = (text: string) => Uint8Array.from(Buffer.from(text.replace(/^0x/, ""), "hex"))

describe("card auth key and binding", () => {
  it("matches the User Gateway's vector for v1", () => {
    expect(hex(cardAuthSeed(BigInt(vector.msk)))).toBe(vector.seedV1)
    const key = cardAuthKey(BigInt(vector.msk))
    expect(hex(key.publicKey)).toBe(vector.cardAuthPubV1)
    expect(hex(bindingDigest(key.publicKey, unhex(vector.oxideAccount)))).toBe(vector.bindingDigest)
  })

  it("matches the vector for v2, with the salt after a passkey removal", () => {
    const key = cardAuthKey(BigInt(vector.msk), unhex(vector.salt))
    expect(hex(key.seed)).toBe(vector.seedV2)
    expect(hex(key.publicKey)).toBe(vector.cardAuthPubV2)
  })

  it("signs a challenge with the label, verifiable with the public key", () => {
    const key = cardAuthKey(BigInt(vector.msk))
    const challenge = new Uint8Array(32).fill(7)
    const signature = signCardChallenge(key, challenge)
    const message = new Uint8Array([
      ...new TextEncoder().encode(CARD_CHALLENGE_LABEL),
      ...challenge,
    ])
    expect(ed25519.verify(signature, message, key.publicKey)).toBe(true)
    expect(ed25519.verify(signature, challenge, key.publicKey)).toBe(false)
  })

  it("refuses a binding with wrong input lengths, and binds the salt in a rotation", () => {
    const key = cardAuthKey(1n)
    expect(() => bindingDigest(key.publicKey, new Uint8Array(32))).toThrow(/20-byte/)
    const a = rotationDigest(
      key.publicKey,
      new Uint8Array(20),
      new Uint8Array(32),
      new Uint8Array(32),
    )
    const b = rotationDigest(
      key.publicKey,
      new Uint8Array(20),
      new Uint8Array(32),
      new Uint8Array(32).fill(1),
    )
    expect(hex(a)).not.toBe(hex(b))
  })
})

describe("Vault secrets", () => {
  it("derives the same Vault from the account secret on every device, and another for the next index", async () => {
    const a = await vaultSecrets(123n, 0)
    expect(await vaultSecrets(123n, 0)).toEqual(a)
    expect((await vaultSecrets(123n, 1)).secretKey).not.toBe(a.secretKey)
    expect((await vaultSecrets(124n, 0)).secretKey).not.toBe(a.secretKey)
    expect(a.salt).not.toBe(a.secretKey)
  })
})

describe("base64url", () => {
  it.each([0, 1, 2, 3, 31, 32, 33])("round-trips %i bytes as Node does", (n) => {
    const bytes = Uint8Array.from({ length: n }, (_, i) => (i * 37 + 11) % 256)
    expect(toBase64Url(bytes)).toBe(Buffer.from(bytes).toString("base64url"))
    expect(Buffer.from(fromBase64Url(toBase64Url(bytes))).equals(Buffer.from(bytes))).toBe(true)
  })
})
