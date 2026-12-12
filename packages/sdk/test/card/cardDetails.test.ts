import {
  createCipheriv,
  generateKeyPairSync,
  privateDecrypt,
  randomBytes,
  constants,
} from "node:crypto"
import { describe, expect, it } from "vitest"
import { decryptCardDetails, openCardDetailsSession } from "../../src/card/cardDetails.js"

// The provider's side, as the provider simulator in zkmoney-card does it with node:crypto: decrypt
// the session secret with RSA-OAEP(SHA-256), then answer with AES-256-GCM, tag appended.
function provider() {
  const keys = generateKeyPairSync("rsa", { modulusLength: 2048 })
  const publicKey = keys.publicKey.export({ type: "spki", format: "der" }).toString("base64")
  const answer = (sessionKey: string, details: object) => {
    const secret = privateDecrypt(
      { key: keys.privateKey, padding: constants.RSA_PKCS1_OAEP_PADDING, oaepHash: "sha256" },
      Buffer.from(sessionKey, "base64"),
    )
    const iv = randomBytes(12)
    const cipher = createCipheriv("aes-256-gcm", secret, iv)
    const data = Buffer.concat([
      cipher.update(JSON.stringify(details)),
      cipher.final(),
      cipher.getAuthTag(),
    ])
    return { encrypted: data.toString("base64"), iv: iv.toString("base64") }
  }
  return { publicKey, answer }
}

const DETAILS = { pan: "4111111111111111", cvv: "123", expiry: "12/29" }

describe("card details", () => {
  it("reads what the provider encrypted to the session secret", async () => {
    const p = provider()
    const session = await openCardDetailsSession(p.publicKey)
    expect(session.secret).toHaveLength(32)
    const reply = p.answer(session.sessionKey, DETAILS)
    expect(await decryptCardDetails(session.secret, reply)).toEqual(DETAILS)
  })

  it("takes a PEM public key", async () => {
    const p = provider()
    const pem = `-----BEGIN PUBLIC KEY-----\n${p.publicKey}\n-----END PUBLIC KEY-----`
    const session = await openCardDetailsSession(pem)
    const reply = p.answer(session.sessionKey, DETAILS)
    expect(await decryptCardDetails(session.secret, reply)).toEqual(DETAILS)
  })

  it("refuses a reply for another session", async () => {
    const p = provider()
    const a = await openCardDetailsSession(p.publicKey)
    const b = await openCardDetailsSession(p.publicKey)
    const reply = p.answer(a.sessionKey, DETAILS)
    await expect(decryptCardDetails(b.secret, reply)).rejects.toThrow()
  })

  it("refuses a reply with a changed tag", async () => {
    const p = provider()
    const session = await openCardDetailsSession(p.publicKey)
    const reply = p.answer(session.sessionKey, DETAILS)
    const bytes = Buffer.from(reply.encrypted, "base64")
    bytes[bytes.length - 1] = bytes[bytes.length - 1]! ^ 1
    await expect(
      decryptCardDetails(session.secret, { ...reply, encrypted: bytes.toString("base64") }),
    ).rejects.toThrow()
  })
})
