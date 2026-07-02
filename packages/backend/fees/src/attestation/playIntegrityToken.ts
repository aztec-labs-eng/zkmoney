import { aeskw, gcm } from "@noble/ciphers/aes.js"
import { p256 } from "@noble/curves/nist.js"
import { sha256 } from "@noble/hashes/sha2.js"

export interface PlayIntegrityPayload {
  requestDetails?: {
    requestPackageName?: string
    nonce?: string
    timestampMillis?: string
  }
  appIntegrity?: {
    appRecognitionVerdict?: string
    packageName?: string
  }
  deviceIntegrity?: {
    deviceRecognitionVerdict?: string[]
  }
}

export interface VerdictResult {
  ok: boolean
  detail?: string
  appRecognition: string
  deviceRecognition: string[]
  packageName: string
  environment: "production" | "development"
}

function base64urlDecode(str: string): Buffer {
  return Buffer.from(str.replace(/-/g, "+").replace(/_/g, "/"), "base64")
}

/**
 * Decrypt a Play Integrity token locally and verify Google's signature.
 * Token format: header.encryptedKey.nonce.ciphertext.authTag (JWE compact),
 * wrapping an ES256 JWS whose payload is the verdict JSON.
 */
export function decryptPlayIntegrityToken(
  token: string,
  encryptionKeyB64: string,
  signingKeyB64: string,
): PlayIntegrityPayload {
  const parts = token.split(".")
  if (parts.length !== 5) throw new Error("malformed token: expected 5 JWE segments")
  const [headerB64, encryptedKeyB64, nonceB64, ciphertextB64, authTagB64] = parts

  const kek = Buffer.from(encryptionKeyB64, "base64")
  const contentKey = aeskw(kek).decrypt(base64urlDecode(encryptedKeyB64))

  const ciphertext = base64urlDecode(ciphertextB64)
  const authTag = base64urlDecode(authTagB64)
  const ciphertextWithTag = new Uint8Array(ciphertext.length + authTag.length)
  ciphertextWithTag.set(ciphertext)
  ciphertextWithTag.set(authTag, ciphertext.length)

  // Per JWE, the AAD is the protected header's base64url string bytes, not the decoded header.
  const aad = Buffer.from(headerB64, "utf8")
  const jws = Buffer.from(
    gcm(contentKey, base64urlDecode(nonceB64), aad).decrypt(ciphertextWithTag),
  ).toString("utf8")

  const jwsParts = jws.split(".")
  if (jwsParts.length !== 3) throw new Error("malformed inner JWS")
  const [jwsHeaderB64, jwsPayloadB64, jwsSignatureB64] = jwsParts

  const publicKeyRaw = Buffer.from(signingKeyB64, "base64")
  // Accept both 0x04-prefixed 65-byte and raw 64-byte x||y keys.
  const publicKey =
    publicKeyRaw.length === 64 ? Buffer.concat([Buffer.from([0x04]), publicKeyRaw]) : publicKeyRaw

  const signature = base64urlDecode(jwsSignatureB64)
  if (signature.length !== 64) throw new Error("malformed JWS signature: expected 64 bytes")
  const signedData = sha256(Buffer.from(`${jwsHeaderB64}.${jwsPayloadB64}`, "utf8"))
  const isValid = p256.verify(signature, signedData, publicKey, { prehash: false, lowS: false })
  if (!isValid) throw new Error("Play Integrity token signature verification failed")

  return JSON.parse(base64urlDecode(jwsPayloadB64).toString("utf8")) as PlayIntegrityPayload
}

/** Nonce the client must have bound into its integrity request: base64url(SHA-256(clientDataHash || signature)). */
export function expectedNonce(clientDataHash: Uint8Array, signature: Uint8Array): string {
  const bound = new Uint8Array(clientDataHash.length + signature.length)
  bound.set(clientDataHash)
  bound.set(signature, clientDataHash.length)
  return Buffer.from(sha256(bound)).toString("base64url")
}

export function nonceMatches(
  payload: PlayIntegrityPayload,
  clientDataHash: Uint8Array,
  signature: Uint8Array,
): boolean {
  const tokenNonce = (payload.requestDetails?.nonce ?? "").replace(/=+$/, "")
  return tokenNonce.length > 0 && tokenNonce === expectedNonce(clientDataHash, signature)
}

/**
 * Check the Play verdicts. `allowDev` relaxes verdict/package failures to
 * environment "development" (sandbox/emulator builds) — never the crypto.
 */
export function evaluateVerdicts(
  payload: PlayIntegrityPayload,
  expectedPackageName: string,
  allowDev: boolean,
): VerdictResult {
  const appRecognition = payload.appIntegrity?.appRecognitionVerdict ?? "UNKNOWN"
  const deviceRecognition = payload.deviceIntegrity?.deviceRecognitionVerdict ?? []
  const packageName = payload.requestDetails?.requestPackageName ?? ""

  const failures: string[] = []
  if (appRecognition !== "PLAY_RECOGNIZED") failures.push(`appRecognitionVerdict=${appRecognition}`)
  if (
    !deviceRecognition.includes("MEETS_DEVICE_INTEGRITY") &&
    !deviceRecognition.includes("MEETS_STRONG_INTEGRITY")
  ) {
    failures.push(`deviceRecognitionVerdict=[${deviceRecognition.join(",")}]`)
  }
  if (packageName !== expectedPackageName) failures.push(`requestPackageName=${packageName}`)

  const strict = failures.length === 0
  return {
    ok: strict || allowDev,
    detail: strict ? undefined : failures.join("; "),
    appRecognition,
    deviceRecognition,
    packageName,
    environment: strict ? "production" : "development",
  }
}
