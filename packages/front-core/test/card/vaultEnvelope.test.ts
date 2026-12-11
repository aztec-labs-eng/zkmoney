import { constants, createDecipheriv, generateKeyPairSync, privateDecrypt } from "node:crypto"
import { webcrypto } from "node:crypto"
import { describe, expect, it } from "vitest"
import { sealVaultEnvelope } from "../../src/engine/card/vaultEnvelope"

describe("sealVaultEnvelope", () => {
  it("opens with the KMS private key and the Vault address as AAD", async () => {
    const kms = generateKeyPairSync("rsa", {
      modulusLength: 2048,
      publicKeyEncoding: { type: "spki", format: "pem" },
      privateKeyEncoding: { type: "pkcs8", format: "pem" },
    })
    const vault = "0xABCDEF"
    const env = await sealVaultEnvelope(
      webcrypto as unknown as Crypto,
      { id: "k1", publicKeyPem: kms.publicKey },
      vault,
      { secretKey: 11n, salt: 22n },
    )
    expect(env.kmsKeyId).toBe("k1")
    const dataKey = privateDecrypt(
      { key: kms.privateKey, padding: constants.RSA_PKCS1_OAEP_PADDING, oaepHash: "sha256" },
      Buffer.from(env.wrappedKey, "base64"),
    )
    const body = Buffer.from(env.ciphertext, "base64")
    const decipher = createDecipheriv("aes-256-gcm", dataKey, Buffer.from(env.nonce, "base64"))
    decipher.setAAD(Buffer.from(vault.toLowerCase()))
    decipher.setAuthTag(body.subarray(body.length - 16))
    const plain = Buffer.concat([decipher.update(body.subarray(0, body.length - 16)), decipher.final()])
    expect(JSON.parse(plain.toString())).toEqual({ secretKey: "11", salt: "22" })
  })
})
