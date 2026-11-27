import { utils } from "@shield-labs/utils"
import { Base64, Bytes, Hex } from "ox"
import { assert } from "ts-essentials"
import { z } from "zod"
import type { PublicKeyRegistry } from "./PublicKeyRegistry.js"
import { poseidon2Hash } from "@zkpassport/poseidon2"
import { bnToLimbStrArray } from "./BigNumParamGen.js"

// JWT structure constants - keep in sync with Noir JWTInput struct
export const JWT_HEADER_MAX_LEN = 256
export const JWT_PAYLOAD_JSON_MAX_LEN = 768
export const JWT_PAYLOAD_MAX_LEN = Math.ceil(JWT_PAYLOAD_JSON_MAX_LEN / 3) * 4
const JWT_SUB_MAX_LEN = 64
const JWT_AUD_MAX_LEN = 128
const JWT_ISS_MAX_LEN = 32
export const EMAIL_LEN = 64

export interface JwtInput {
  header_and_payload: { storage: number[]; len: number }
  /** Byte offset into header_and_payload where the payload base64url starts (index after the '.') */
  base64_decode_offset: number
  signature_limbs: string[]
  public_key_e: string
  public_key_limbs: string[]
  public_key_redc_limbs: string[]
  /** Random field element r such that poseidon2(r, address) equals the JWT nonce claim. */
  nonce_preimage: bigint
}

/**
 * Compute the OAuth nonce string to pass to the provider before the auth redirect.
 * nonce = poseidon2(nonce_preimage, address).toString(10)
 *
 * @param nonce_preimage - Random field element r (generate once, store until JWT comes back)
 * @param address - The Aztec address that will call the contract
 */
export function computeNonce(nonce_preimage: bigint, address: bigint): string {
  return poseidon2Hash([nonce_preimage, address]).toString(10)
}

function fieldToHex(field: bigint): `0x${string}` {
  return ("0x" + field.toString(16).padStart(64, "0")) as `0x${string}`
}

function stringToBoundedBytes(value: string, maxLen: number): Uint8Array {
  const encoded = new TextEncoder().encode(value)
  assert(encoded.length <= maxLen, `String exceeds ${maxLen} byte limit`)
  return encoded
}

export function packLeBytesIntoFields(bytes: Uint8Array | number[], maxLen: number): bigint[] {
  assert(bytes.length <= maxLen, `Byte array exceeds ${maxLen} byte limit`)

  const fieldsNeeded = Math.ceil(maxLen / 31)
  const fields: bigint[] = []

  for (let i = 0; i < fieldsNeeded; i++) {
    let fieldValue = 0n
    let offset = 1n

    for (let j = 0; j < 31; j++) {
      const byteIdx = i * 31 + j
      if (byteIdx < bytes.length) {
        const byte = bytes[byteIdx]!
        assert(byte >= 0 && byte <= 255, `Invalid byte at index ${byteIdx}: ${byte}`)
        fieldValue += BigInt(byte) * offset
      }
      offset *= 256n
    }

    fields.push(fieldValue)
  }

  return fields
}

export function poseidon2HashPackedBytes(bytes: Uint8Array | number[], maxLen: number): bigint {
  return poseidon2Hash(packLeBytesIntoFields(bytes, maxLen))
}

export function poseidon2HashPackedString(value: string, maxLen: number): bigint {
  return poseidon2HashPackedBytes(stringToBoundedBytes(value, maxLen), maxLen)
}

export function processIssuer(iss: string): `0x${string}` {
  return fieldToHex(poseidon2HashPackedString(iss, JWT_ISS_MAX_LEN))
}

/** The zkJWT circuit's `main(jwt, caller)` parameters as an ABI input map. */
export function zkJwtInputMap(input: JwtInput, caller: string) {
  const hex = (x: string | bigint) => "0x" + BigInt(x).toString(16)
  return {
    caller: fieldToHex(BigInt(caller)),
    jwt: {
      base64_decode_offset: input.base64_decode_offset,
      signature_limbs: input.signature_limbs.map(hex),
      public_key_e: hex(input.public_key_e),
      public_key_limbs: input.public_key_limbs.map(hex),
      public_key_redc_limbs: input.public_key_redc_limbs.map(hex),
      nonce_preimage: fieldToHex(input.nonce_preimage),
      header_and_payload: {
        len: input.header_and_payload.len,
        storage: input.header_and_payload.storage,
      },
    },
  }
}

export type JwtProvider = "google" | "apple"

export async function prepareJwtFromProvider(
  jwt: string,
  nonce_preimage: bigint,
  publicKeyRegistry: PublicKeyRegistry,
  provider: JwtProvider,
): Promise<{
  input: JwtInput
  subHash: bigint
  emailHash: bigint
  email: string
  jwk_id: `0x${string}`
}> {
  const [headerBase64Url, payloadBase64Url, signatureBase64Url] = splitJwt(jwt)

  const headerBytes = Array.from(Bytes.fromString(headerBase64Url))
  const base64_decode_offset = headerBytes.length + 1 // +1 for the '.' separator

  const header_and_payload = toBoundedVec(
    Array.from(Bytes.fromString(`${headerBase64Url}.${payloadBase64Url}`)),
    JWT_HEADER_MAX_LEN + 1 + JWT_PAYLOAD_MAX_LEN,
  )

  const sigHex = Base64.toHex(signatureBase64Url)
  const signature_limbs = bnToLimbStrArray(sigHex, Hex.size(sigHex) * 8)

  const jwtDecoded = provider === "google" ? decodeJwt(jwt) : decodeAppleJwt(jwt)

  // Fail fast before proof work; the circuit re-enforces this authoritatively.
  // Apple may send the string "true"; Google sends a boolean (schema-enforced).
  const emailVerified = jwtDecoded.payload.email_verified
  if (emailVerified !== true && emailVerified !== "true") {
    throw new Error("Provider did not mark the email as verified (email_verified is not true)")
  }

  const publicKey =
    provider === "google"
      ? await publicKeyRegistry.getPublicKeyByJwt(jwt)
      : await publicKeyRegistry.getPublicKeyByAppleJwt(jwt)

  const jwk_id = publicKey.jwk_id!

  const sub = jwtDecoded.payload.sub
  const subHash = poseidon2HashPackedString(sub, JWT_SUB_MAX_LEN)

  const email = jwtDecoded.payload.email
  const emailHash = poseidon2HashPackedString(email, EMAIL_LEN)

  // Convert Base64 exponent to bigint
  const eBytes = Base64.toBytes(publicKey.e)
  const eBigInt = Bytes.toBigInt(eBytes)

  const input = {
    header_and_payload,
    base64_decode_offset,
    signature_limbs,
    public_key_e: eBigInt.toString(),
    public_key_limbs: publicKey.limbs.public_key_limbs,
    public_key_redc_limbs: publicKey.limbs.public_key_redc_limbs,
    nonce_preimage,
  }

  return { input, subHash, emailHash, email, jwk_id }
}

export function decodeJwt(jwt: string) {
  const [headerBase64Url, payloadBase64Url] = splitJwt(jwt)
  const header = JSON.parse(Base64.toString(headerBase64Url))
  const payload = JSON.parse(Base64.toString(payloadBase64Url))
  const HeaderSchema = z.object({
    kid: z.string(),
  })
  const PayloadSchema = z.object({
    aud: z.string(),
    sub: z.string(),
    iss: z.string(),
    iat: z.number(),
    email: z.string(),
    email_verified: z.boolean(),
  })
  return {
    header: HeaderSchema.parse(header),
    payload: PayloadSchema.parse(payload),
  }
}

export function decodeAppleJwt(jwt: string) {
  const [headerBase64Url, payloadBase64Url] = splitJwt(jwt)
  const header = JSON.parse(Base64.toString(headerBase64Url))
  const payload = JSON.parse(Base64.toString(payloadBase64Url))
  const HeaderSchema = z.object({
    kid: z.string(),
  })
  const PayloadSchema = z.object({
    iss: z.string(),
    aud: z.string(),
    exp: z.number(),
    iat: z.number(),
    sub: z.string(),
    email: z.string(),
    // Apple deviates from OIDC and may send email_verified as the string "true".
    email_verified: z.union([z.boolean(), z.enum(["true", "false"])]),
    auth_time: z.number(),
  })
  return {
    header: HeaderSchema.parse(header),
    payload: PayloadSchema.parse(payload),
  }
}

export function splitJwt(jwt: string) {
  const [headerBase64Url, payloadBase64Url, signatureBase64Url] = jwt.split(".")
  assert(headerBase64Url && payloadBase64Url && signatureBase64Url, "invalid jwt")
  return [headerBase64Url, payloadBase64Url, signatureBase64Url] as const
}

export function toBoundedVec(arr: number[], maxLen: number) {
  const storage = utils.arrayPadEnd(arr, maxLen, 0)
  return { storage, len: arr.length }
}

export function processAud(aud: string): `0x${string}` {
  return fieldToHex(poseidon2HashPackedString(aud, JWT_AUD_MAX_LEN))
}
