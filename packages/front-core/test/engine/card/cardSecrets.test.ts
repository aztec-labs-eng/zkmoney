// @vitest-environment node
import { webcrypto } from "node:crypto"
import { describe, expect, it } from "vitest"
import { makeSessionKey } from "../../../src/engine/card/cardSecrets"

const subtle = webcrypto.subtle
const b64 = (bytes: ArrayBuffer | Uint8Array) =>
  Buffer.from(bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes)).toString("base64")

describe("card secrets session key", () => {
  it("lets only the provider read the session id, and the browser read the provider's answer", async () => {
    // The provider's key pair.
    const pair = await subtle.generateKey(
      {
        name: "RSA-OAEP",
        modulusLength: 2048,
        publicExponent: new Uint8Array([1, 0, 1]),
        hash: "SHA-512",
      },
      true,
      ["encrypt", "decrypt"],
    )
    const spki = b64(await subtle.exportKey("spki", pair.publicKey))
    const pem = `-----BEGIN PUBLIC KEY-----\n${spki}\n-----END PUBLIC KEY-----`

    const session = await makeSessionKey(pem, webcrypto as unknown as Crypto)

    // The provider decrypts the session id, and encrypts the card data under the session key.
    const keyText = Buffer.from(
      await subtle.decrypt(
        { name: "RSA-OAEP" },
        pair.privateKey,
        Buffer.from(session.sessionId, "base64"),
      ),
    ).toString("utf8")
    const aes = await subtle.importKey(
      "raw",
      Buffer.from(keyText, "base64"),
      { name: "AES-GCM" },
      false,
      ["encrypt"],
    )
    const seal = async (text: string) => {
      const iv = webcrypto.getRandomValues(new Uint8Array(12))
      const data = await subtle.encrypt(
        { name: "AES-GCM", iv, tagLength: 128 },
        aes,
        new TextEncoder().encode(text),
      )
      return { iv: b64(iv), data: b64(data) }
    }
    const secrets = {
      encryptedPan: await seal("4111111111111111"),
      encryptedCvc: await seal("123"),
    }

    expect(await session.decrypt(secrets)).toEqual({ pan: "4111111111111111", cvc: "123" })
  })

  it("makes a new session key each time", async () => {
    const pair = await subtle.generateKey(
      {
        name: "RSA-OAEP",
        modulusLength: 2048,
        publicExponent: new Uint8Array([1, 0, 1]),
        hash: "SHA-512",
      },
      true,
      ["encrypt", "decrypt"],
    )
    const pem = `-----BEGIN PUBLIC KEY-----\n${b64(
      await subtle.exportKey("spki", pair.publicKey),
    )}\n-----END PUBLIC KEY-----`
    const a = await makeSessionKey(pem, webcrypto as unknown as Crypto)
    const b = await makeSessionKey(pem, webcrypto as unknown as Crypto)
    expect(a.sessionId).not.toBe(b.sessionId)
  })
})
