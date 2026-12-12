import { describe, expect, it } from "vitest"
import { groupedPan, openDetails, openDetailsSession } from "../../src/card/cardDetails"

const b64 = (data: ArrayBuffer | Uint8Array) =>
  Buffer.from(data instanceof Uint8Array ? data : new Uint8Array(data)).toString("base64")

describe("card details session", () => {
  it("opens what the provider encrypts to its session secret", async () => {
    const pair = await crypto.subtle.generateKey(
      {
        name: "RSA-OAEP",
        modulusLength: 2048,
        publicExponent: new Uint8Array([1, 0, 1]),
        hash: "SHA-1",
      },
      true,
      ["encrypt", "decrypt"],
    )
    const spki = b64(await crypto.subtle.exportKey("spki", pair.publicKey))
    const session = await openDetailsSession(spki)

    // The provider's side: opens the session id, then encrypts each secret with the secret.
    const secret = await crypto.subtle.decrypt(
      { name: "RSA-OAEP" },
      pair.privateKey,
      Buffer.from(session.sessionId, "base64"),
    )
    const aes = await crypto.subtle.importKey("raw", secret, "AES-GCM", false, ["encrypt"])
    const seal = async (text: string) => {
      const iv = crypto.getRandomValues(new Uint8Array(12))
      const data = await crypto.subtle.encrypt(
        { name: "AES-GCM", iv },
        aes,
        new TextEncoder().encode(text),
      )
      return { iv: b64(iv), data: b64(data) }
    }
    const opened = await openDetails(session, {
      encryptedPan: await seal("4111111111111111"),
      encryptedCvc: await seal("123"),
    })
    expect(opened).toEqual({ pan: "4111111111111111", cvc: "123" })
    expect(groupedPan(opened.pan)).toBe(["4111", "1111", "1111", "1111"].join(" "))
  })
})
