import { utils } from "@shield-labs/utils"
import { Base64, Bytes, Hex } from "ox"
import { assert } from "ts-essentials"
import { z } from "zod"
import { PublicKeyRegistry } from "./PublicKeyRegistry.js"
import { poseidon2Hash } from "@zkpassport/poseidon2"
import { bnToLimbStrArray } from "@mach-34/noir-bignum-paramgen"
import {
  JWT_NONCE_LEN,
  JWT_HEADER_MAX_LEN,
  JWT_PAYLOAD_JSON_MAX_LEN,
  JWT_PAYLOAD_MAX_LEN,
  JWT_SUB_MAX_LEN,
  JWT_AUD_MAX_LEN,
  EMAIL_LEN,
} from "../utils/constants.js"

export interface JwtInput {
  header_and_payload: { storage: number[]; len: number }
  payload_json: number[]
  signature_limbs: string[]
  jwt_iat: number
  public_key_e: string
  public_key_limbs: string[]
  public_key_redc_limbs: string[]
  jwk_id: `0x${string}`
  jwt_nonce: number[]
  email_bytes: Uint8Array
  emailHash?: `0x${string}`
}

export async function prepareJwtFromGoogle(
  jwt: string,
  publicKeyRegistry: PublicKeyRegistry,
  noir?: boolean,
): Promise<{ input: JwtInput; subHash?: bigint; emailHash?: bigint; email?: string }> {
  console.log("jwt", jwt)
  const [headerBase64Url, payloadBase64Url, signatureBase64Url] = splitJwt(jwt)

  const header_and_payload = toBoundedVec(
    Array.from(Bytes.fromString(`${headerBase64Url}.${payloadBase64Url}`)),
    JWT_HEADER_MAX_LEN + 1 + JWT_PAYLOAD_MAX_LEN,
  )

  const payload_json = utils.arrayPadEnd(
    Array.from(Base64.toBytes(payloadBase64Url)),
    JWT_PAYLOAD_JSON_MAX_LEN,
    " ".charCodeAt(0),
  )

  const sigHex = Base64.toHex(signatureBase64Url)

  const signature_limbs = bnToLimbStrArray(sigHex, Hex.size(sigHex) * 8)

  const jwtDecoded = decodeJwt(jwt)

  const publicKey = await publicKeyRegistry.getPublicKeyByJwt(jwt)

  const jwt_iat = jwtDecoded.payload.iat

  const sub = jwtDecoded.payload.sub
  const subBytes = stringToFixedByteArray(sub, JWT_SUB_MAX_LEN)
  const subHash = poseidon2Hash(bytesToFields(subBytes))
  const jwt_nonce = blockNumberToNoirNonce(jwtDecoded.payload.nonce)

  const email = jwtDecoded.payload.email
  const emailBytes = stringToFixedByteArray(email, EMAIL_LEN)
  const emailHash = poseidon2Hash(bytesToFields(emailBytes))

  // Convert Base64 exponent to bigint
  const eBytes = Base64.toBytes(publicKey.e)
  const eBigInt = Bytes.toBigInt(eBytes)

  // Get jwk_id from the public key
  const jwk_id = publicKey.jwk_id!

  let input: JwtInput
  if (noir) {
    const emailHash2 = poseidon2Hash([BigInt(subHash), BigInt(emailHash)])

    input = {
      header_and_payload,
      payload_json,
      signature_limbs,
      jwt_iat,
      public_key_e: eBigInt.toString(),
      public_key_limbs: publicKey.limbs.public_key_limbs,
      public_key_redc_limbs: publicKey.limbs.public_key_redc_limbs,
      jwk_id,
      jwt_nonce,
      emailHash: `0x${emailHash2.toString(16).padStart(64, "0")}`,
      email_bytes: emailBytes,
    }
  } else {
    input = {
      header_and_payload,
      payload_json,
      signature_limbs,
      jwt_iat,
      public_key_e: eBigInt.toString(),
      public_key_limbs: publicKey.limbs.public_key_limbs,
      public_key_redc_limbs: publicKey.limbs.public_key_redc_limbs,
      jwk_id,
      jwt_nonce,
      email_bytes: emailBytes,
    }
  }

  console.log("input", input)

  return { input, subHash, emailHash, email }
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
    nonce: z.string(),
    email: z.string(),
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

export function noirPackBytes(arr: number[]) {
  // keep in sync with Noir
  const arrPadded = utils.arrayPadEnd(arr, (Math.floor(arr.length / 31) + 1) * 31, 0)
  const res = []
  for (let i = 0; i < arrPadded.length / 31; i++) {
    const chunk = arrPadded.slice(i * 31, i * 31 + 31)
    res.push(fieldFromBytes(chunk))
  }
  return res

  function fieldFromBytes(bytes: number[]) {
    assert(bytes.length < 32, `fieldFromBytes: N must be less than 32. Got: ${bytes.length}`)
    let asField = 0n
    let offset = 1n
    for (let i = 0; i < bytes.length; i++) {
      asField += BigInt(bytes[i]!) * offset
      offset *= 256n
    }
    return asField
  }
}

export async function getEmailHashFromJwt(jwt: string) {
  // Decode JWT and extract email and subject
  const { payload } = decodeJwt(jwt)
  const { email, sub } = payload

  // Hash email
  const preEmailBytes = stringToFixedByteArray(email, EMAIL_LEN)
  const preEmailHash = poseidon2Hash(bytesToFields(preEmailBytes))

  // Hash subject
  const subBytes = stringToFixedByteArray(sub, JWT_SUB_MAX_LEN)
  const subHash = poseidon2Hash(bytesToFields(subBytes))

  // Combine hashes
  return poseidon2Hash([BigInt(subHash), BigInt(preEmailHash)])
}

export async function getEmailHashFromDecodedJwt(email: string, sub: string) {
  const preEmailBytes = stringToFixedByteArray(email, EMAIL_LEN)
  const preEmailHash = poseidon2Hash(bytesToFields(preEmailBytes))
  const subBytes = stringToFixedByteArray(sub, JWT_SUB_MAX_LEN)
  const subHash = poseidon2Hash(bytesToFields(subBytes))
  return poseidon2Hash([BigInt(subHash), BigInt(preEmailHash)])
}

export function blockNumberToNoirNonce(blockNumber: string | number | bigint): number[] {
  console.log("blockNumberToNoirNonce", blockNumber)
  const blockStr =
    typeof blockNumber === "string" ? blockNumber.replace("0x", "") : blockNumber.toString()
  console.log("length", blockStr.length)
  const nonceBytes = Array.from(Bytes.fromString(blockStr))
  return utils.arrayPadEnd(nonceBytes, JWT_NONCE_LEN, 0)
}

export function paddedByte32(bytes: Uint8Array): Uint8Array {
  const fixedArray = new Uint8Array(32) // Initializes 64-byte array filled with zeros
  fixedArray.set(bytes.slice(0, 32)) // Truncate if necessary
  return fixedArray
}

/**
 * Converts an email string into a fixed 64-byte Uint8Array.
 * Pads with zeros if shorter, truncates if longer.
 */
export function stringToFixedByteArray(string: string, length: number): Uint8Array {
  const encoder = new TextEncoder() // UTF-8 encoder
  const encoded = encoder.encode(string) // Encode the email (e.g., 23 bytes for "niallcheetham@gmail.com")
  const fixedArray = new Uint8Array(length) // Initializes 64-byte array filled with zeros

  // Copy the encoded email into the fixed array
  fixedArray.set(encoded.slice(0, length)) // Truncate if necessary
  return fixedArray
}

export function bytesToFields(bytes: Uint8Array): bigint[] {
  return Array.from(bytes, (byte) => BigInt(byte))
}

export function processAud(aud: string): `0x${string}` {
  const audBytes = stringToFixedByteArray(aud, JWT_AUD_MAX_LEN)
  const audFields = bytesToFields(audBytes)
  const audHash = poseidon2Hash(audFields)
  return ("0x" + audHash.toString(16).padStart(64, "0")) as `0x${string}`
}

export function emailToFixedByteArray(email: string): Uint8Array {
  const encoder = new TextEncoder() // UTF-8 encoder
  const encoded = encoder.encode(email) // Encode the email (e.g., 23 bytes for "niallcheetham@gmail.com")
  const fixedArray = new Uint8Array(EMAIL_LEN) // Initializes 64-byte array filled with zeros

  // Copy the encoded email into the fixed array
  fixedArray.set(encoded.slice(0, EMAIL_LEN)) // Truncate if necessary
  return fixedArray
}
