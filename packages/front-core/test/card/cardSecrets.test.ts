// @vitest-environment node
import { webcrypto } from "node:crypto"
import { describe, expect, it } from "vitest"
import { createDetailsSession } from "../../src/card/cardSecrets"

describe("card details session", () => {
  it("decrypts what the provider encrypts to the session secret", async () => {
    const s = await createDetailsSession({ insecureDev: true })
    // The dev session id is the base64 secret, so the test plays the provider.
    const key = await webcrypto.subtle.importKey("raw", Buffer.from(s.sessionId, "base64"), "AES-GCM", false, ["encrypt"])
    const iv = webcrypto.getRandomValues(new Uint8Array(12))
    const data = await webcrypto.subtle.encrypt({ name: "AES-GCM", iv }, key, new TextEncoder().encode("4111111111111111"))
    const field = JSON.stringify({ iv: Buffer.from(iv).toString("base64"), data: Buffer.from(data).toString("base64") })
    expect(await s.decrypt(field)).toBe("4111111111111111")
  })

  it("does not put the secret in the session id when the provider key is given", async () => {
    const { publicKey } = await webcrypto.subtle.generateKey(
      { name: "RSA-OAEP", modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: "SHA-1" },
      true,
      ["encrypt", "decrypt"],
    )
    const pem = `-----BEGIN PUBLIC KEY-----\n${Buffer.from(await webcrypto.subtle.exportKey("spki", publicKey)).toString("base64")}\n-----END PUBLIC KEY-----`
    const s = await createDetailsSession({ publicKeyPem: pem })
    expect(Buffer.from(s.sessionId, "base64")).toHaveLength(256)
  })
})
