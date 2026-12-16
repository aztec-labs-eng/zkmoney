import { describe, expect, it } from "vitest"
import {
  bindChallenge,
  buildBindBody,
  deriveCardAuthKey,
  requestDigest,
  signRequest,
} from "../src/auth.js"
import { assertionDigest, SoftwarePasskey } from "../src/passkey.js"
import { be, fromHex, toBase64Url, toHex, verifyDigest } from "../src/p256.js"

// Every vector below comes from Python (`hashlib` and `cryptography`), not from this package.
const SECRET = fromHex(`${"00".repeat(24)}1234567890abcdef`)
const SALT = "aabbccdd".repeat(8)

describe("card auth key", () => {
  it("derives the scalar and the public key that Python derives", () => {
    const key = deriveCardAuthKey(SECRET, SALT)
    expect(toHex(key.publicKey.x)).toBe(
      "adbcb9c3d43c1f1003ca906063ba7903d7aec88f8cb2a34ec287e9123dfb2cbc",
    )
    expect(toHex(key.publicKey.y)).toBe(
      "295fec5ea26164b35cd19decde51a1a0cef1dd5c923553ae8ded223e660c0dfa",
    )
  })

  it("changes with the server salt, so a salt rotation revokes the old key", () => {
    const a = deriveCardAuthKey(SECRET, SALT)
    const b = deriveCardAuthKey(SECRET, "11".repeat(32))
    expect(toHex(a.publicKey.x)).not.toBe(toHex(b.publicKey.x))
  })

  it("refuses a secret that is not 32 bytes", () => {
    expect(() => deriveCardAuthKey(new Uint8Array(31), SALT)).toThrow(/32 bytes/)
  })
})

describe("request signing", () => {
  const digest = "44ee2049d0d1895dbcf4d7b766000d7ec696c8ed0ca1937721625e2e638f6255"

  it("hashes method, path, body hash and time as api.md says", () => {
    expect(toHex(requestDigest("POST", "/applications", '{"a":1}', 1765000000))).toBe(digest)
  })

  it("accepts a signature that Python made over the digest", () => {
    const key = deriveCardAuthKey(SECRET, SALT)
    const pythonSig = fromHex(
      "96cb015f6bd43c6f337d0781fa2518fb520363ab139379ed26406bdf28a3657f14a87dd5d63cabb170ec96972f907aba88d2eb2271b657690a261a6216497502",
    )
    expect(verifyDigest(key.publicKey, fromHex(digest), pythonSig)).toBe(true)
  })

  it("signs headers that verify, and a changed body does not", () => {
    const key = deriveCardAuthKey(SECRET, SALT)
    const headers = signRequest(key, "0x0abc", "POST", "/applications", '{"a":1}', 1765000000)
    expect(headers["x-card-account"]).toBe("0x0abc")
    expect(headers["x-card-time"]).toBe("1765000000")
    const sig = fromHex(
      toHex(Uint8Array.from(atob(headers["x-card-sig"].replace(/-/g, "+").replace(/_/g, "/")), (c) => c.charCodeAt(0))),
    )
    expect(sig.length).toBe(64)
    expect(verifyDigest(key.publicKey, fromHex(digest), sig)).toBe(true)
    expect(verifyDigest(key.publicKey, requestDigest("POST", "/applications", '{"a":2}', 1765000000), sig)).toBe(
      false,
    )
  })
})

describe("bind", () => {
  const pub = { x: new Uint8Array(32).fill(1), y: new Uint8Array(32).fill(2) }

  it("hashes the bind challenge as api.md says", () => {
    expect(toHex(bindChallenge(0x0abcn, pub, "nonce-123"))).toBe(
      "a0f2a16852c740bbb37cce2ff5e85ac06d21476688cb732222a153424b1931e5",
    )
  })

  it("sends a passkey assertion over the challenge, the passkey set and the instance", async () => {
    const passkey = new SoftwarePasskey(0x1111n)
    const cardAuth = deriveCardAuthKey(SECRET, SALT)
    const instance = {
      classId: "0x01",
      salt: "0x02",
      deployer: "0x00",
      initHash: "0x03",
      immutablesHash: "0x04",
      publicKeys: "0x05",
    }
    const body = await buildBindBody({
      account: "0x0abc",
      nonce: "nonce-123",
      cardAuth,
      instance,
      passkey,
    })
    expect(body.instance).toEqual(instance)
    expect(body.passkeySet).toHaveLength(1)
    expect(body.passkey.x).toBe(`0x${toHex(passkey.publicKey.x)}`)
    expect(body.cardAuthPub.x).toBe(`0x${toHex(cardAuth.publicKey.x)}`)
    // The assertion verifies as a WebAuthn ES256 signature over authData || sha256(clientDataJSON).
    const authData = fromHex(body.webauthn.authenticatorData)
    const clientData = fromHex(body.webauthn.clientDataJSON)
    expect(authData).toHaveLength(37)
    const parsed = JSON.parse(new TextDecoder().decode(clientData)) as { challenge: string; type: string }
    expect(parsed.type).toBe("webauthn.get")
    expect(parsed.challenge).toBe(toBase64Url(bindChallenge(0x0abcn, cardAuth.publicKey, "nonce-123")))
    expect(
      verifyDigest(passkey.publicKey, assertionDigest(authData, clientData), fromHex(body.webauthn.signature)),
    ).toBe(true)
  })
})

describe("big-endian helper", () => {
  it("refuses a value that does not fit", () => {
    expect(() => be(256n, 1)).toThrow(/does not fit/)
  })
})
