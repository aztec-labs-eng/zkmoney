// Synthesizes a Play Integrity token the way Google does: ES256 JWS wrapped
// in an A256KW + A256GCM JWE (header string as AAD).

import { randomBytes } from "node:crypto"
import { aeskw, gcm } from "@noble/ciphers/aes.js"
import { p256 } from "@noble/curves/nist.js"
import { sha256 } from "@noble/hashes/sha2.js"

const b64u = (bytes: Uint8Array | Buffer): string => Buffer.from(bytes).toString("base64url")

export function makeKeys() {
  const kek = randomBytes(32)
  const { secretKey, publicKey } = p256.keygen()
  const uncompressedPublicKey = p256.getPublicKey(secretKey, false)
  return { kek, secretKey, publicKey, uncompressedPublicKey }
}

export function buildToken(payload: object, kek: Uint8Array, signingSecretKey: Uint8Array): string {
  const jwsHeader = b64u(Buffer.from(JSON.stringify({ alg: "ES256" })))
  const jwsPayload = b64u(Buffer.from(JSON.stringify(payload)))
  const signature = p256.sign(
    sha256(Buffer.from(`${jwsHeader}.${jwsPayload}`, "utf8")),
    signingSecretKey,
    { prehash: false },
  )
  const jws = `${jwsHeader}.${jwsPayload}.${b64u(signature)}`

  const contentKey = randomBytes(32)
  const wrappedKey = aeskw(kek).encrypt(contentKey)
  const iv = randomBytes(12)
  const jweHeader = b64u(Buffer.from(JSON.stringify({ alg: "A256KW", enc: "A256GCM" })))
  const ciphertextWithTag = gcm(contentKey, iv, Buffer.from(jweHeader, "utf8")).encrypt(
    Buffer.from(jws, "utf8"),
  )
  const ciphertext = ciphertextWithTag.slice(0, -16)
  const authTag = ciphertextWithTag.slice(-16)
  return [jweHeader, b64u(wrappedKey), b64u(iv), b64u(ciphertext), b64u(authTag)].join(".")
}

export function computeNonce(clientDataHash: Uint8Array, signature: Uint8Array): string {
  return Buffer.from(sha256(Buffer.concat([clientDataHash, signature]))).toString("base64url")
}
