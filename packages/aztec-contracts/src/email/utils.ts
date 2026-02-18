import { utils } from "@shield-labs/utils"
import { Base64, Bytes, Hex } from "ox"
import { assert } from "ts-essentials"
import { z } from "zod"
import { PublicKeyRegistry } from "./PublicKeyRegistry.js"
import { poseidon2Hash } from "@zkpassport/poseidon2"
import { bnToLimbStrArray } from "@mach-34/noir-bignum-paramgen"
import { encodeArguments, FunctionAbi } from "@aztec/aztec.js/abi"
import { Fr } from "@aztec/aztec.js/fields"
import { FieldLike } from "@aztec/aztec.js/abi"
import { sha256 } from "@aztec/foundation/crypto/sha256"

// JWT structure constants - keep in sync with Noir JWTInput struct
export const JWT_NONCE_LEN = 64
export const JWT_HEADER_MAX_LEN = 256
export const JWT_PAYLOAD_JSON_MAX_LEN = 768
export const JWT_PAYLOAD_MAX_LEN = Math.ceil(JWT_PAYLOAD_JSON_MAX_LEN / 3) * 4
export const JWT_HEADER_AND_PAYLOAD_MAX_LEN = JWT_HEADER_MAX_LEN + 1 + JWT_PAYLOAD_MAX_LEN // 1281
const JWT_SUB_MAX_LEN = 64
const JWT_AUD_MAX_LEN = 128
const JWT_ISS_MAX_LEN = 32
export const EMAIL_LEN = 64
export const LIMBS_LEN = 18

export type EncodedJwtInput = {
  header_and_payload: (bigint | number)[]
  payload_json: (bigint | number)[]
  signature_limbs: (bigint | number)[]
  jwt_iat: bigint | number
  public_key_e: bigint | number
  public_key_limbs: (bigint | number)[]
  public_key_redc_limbs: (bigint | number)[]
  jwk_id: FieldLike
  jwt_nonce: (bigint | number)[]
  email_bytes: (bigint | number)[]
}

export interface JwtInput {
  header_and_payload: { storage: number[]; len: number }
  payload_json: number[]
  signature_limbs: string[]
  jwt_iat: number
  public_key_e: string
  public_key_limbs: string[]
  public_key_redc_limbs: string[]
  jwk_id: `0x${string}`
  jwt_nonce: (bigint | number)[]
  email_bytes: Uint8Array
}

/**
 * Converts a JwtInput from utils.ts to the test's JwtInput type.
 */
export function encodeJwtInput(input: JwtInput): EncodedJwtInput {
  return {
    header_and_payload: input.header_and_payload.storage.slice(0, input.header_and_payload.len),
    payload_json: input.payload_json.map(Number),
    signature_limbs: input.signature_limbs.map((x) => BigInt(x)),
    jwt_iat: BigInt(input.jwt_iat),
    public_key_e: BigInt(input.public_key_e),
    public_key_limbs: input.public_key_limbs.map((x) => BigInt(x)),
    public_key_redc_limbs: input.public_key_redc_limbs.map((x) => BigInt(x)),
    jwk_id: Fr.fromHexString(input.jwk_id), // If FieldLike is just a hex string, this is fine
    jwt_nonce: input.jwt_nonce.map(Number),
    email_bytes: Array.from(input.email_bytes).map(Number),
  }
}

/**
 * Serialize JwtInput into the exact field array that Noir `JWTInput::deserialize([Field; N])` expects.
 *
 * Uses `encodeArguments` with a manually specified ABI type matching the Noir struct definition
 * (bounded vec storage+len, fixed arrays, u128 limbs, etc.).
 *
 * @throws Error if JWT input validation fails
 */
export function serializeJwtInputToFields(input: JwtInput): Fr[] {
  // Validate input structure
  assert(
    input.header_and_payload.storage.length === JWT_HEADER_AND_PAYLOAD_MAX_LEN,
    `header_and_payload.storage must have length ${JWT_HEADER_AND_PAYLOAD_MAX_LEN}`,
  )
  assert(
    input.payload_json.length === JWT_PAYLOAD_JSON_MAX_LEN,
    `payload_json must have length ${JWT_PAYLOAD_JSON_MAX_LEN}`,
  )
  assert(
    input.signature_limbs.length === LIMBS_LEN,
    `signature_limbs must have length ${LIMBS_LEN}`,
  )
  assert(
    input.public_key_limbs.length === LIMBS_LEN,
    `public_key_limbs must have length ${LIMBS_LEN}`,
  )
  assert(
    input.public_key_redc_limbs.length === LIMBS_LEN,
    `public_key_redc_limbs must have length ${LIMBS_LEN}`,
  )
  assert(input.jwt_nonce.length === JWT_NONCE_LEN, `jwt_nonce must have length ${JWT_NONCE_LEN}`)
  assert(input.email_bytes.length === EMAIL_LEN, `email_bytes must have length ${EMAIL_LEN}`)

  const jwtArg = {
    header_and_payload: {
      storage: input.header_and_payload.storage,
      len: input.header_and_payload.len,
    },
    payload_json: input.payload_json,
    signature_limbs: input.signature_limbs.map((x) => BigInt(x)),
    jwt_iat: BigInt(input.jwt_iat),
    public_key_e: BigInt(input.public_key_e),
    public_key_limbs: input.public_key_limbs.map((x) => BigInt(x)),
    public_key_redc_limbs: input.public_key_redc_limbs.map((x) => BigInt(x)),
    jwk_id: Fr.fromHexString(input.jwk_id),
    jwt_nonce: input.jwt_nonce,
    email_bytes: Array.from(input.email_bytes),
  }

  // Minimal ABI wrapper for encoding this struct into a field sequence.
  const abi = {
    name: "jwt_input_serialize",
    ...JWT_ABI_BASE_PROPS,
    parameters: [{ name: "jwt", type: JWT_INPUT_ABI_TYPE }],
  } as unknown as FunctionAbi

  const encoded = encodeArguments(abi, [jwtArg])
  // encodeArguments returns FieldLike[], but we want Fr[] for Capsule values.
  return encoded.map((x: unknown) => {
    if (x instanceof Fr) return x
    if (typeof x === "bigint" || typeof x === "number") return new Fr(x)
    if (typeof x === "string") return Fr.fromHexString(x as `0x${string}`)
    throw new Error(`Unexpected type in encoded JWT fields: ${typeof x}`)
  })
}

const JWT_ABI_BASE_PROPS = {
  isInitializer: false,
  functionType: "private" as const,
  isInternal: false,
  isStatic: false,
  returnTypes: [] as never[],
  errorTypes: {} as Record<string, never>,
}

/**
 * ABI type definition for JWTInput struct.
 * Keep in sync with Noir jwt::verifyJwt::JWTInput.
 */
export const JWT_INPUT_ABI_TYPE = {
  kind: "struct",
  path: "jwt::verifyJwt::JWTInput",
  fields: [
    {
      name: "header_and_payload",
      type: {
        kind: "struct",
        path: "jwt::verifyJwt::BoundedVec_u8",
        fields: [
          {
            name: "storage",
            type: {
              kind: "array",
              length: JWT_HEADER_AND_PAYLOAD_MAX_LEN,
              type: { kind: "integer", sign: "unsigned", width: 8 },
            },
          },
          {
            name: "len",
            type: { kind: "integer", sign: "unsigned", width: 32 },
          },
        ],
      },
    },
    {
      name: "payload_json",
      type: {
        kind: "array",
        length: JWT_PAYLOAD_JSON_MAX_LEN,
        type: { kind: "integer", sign: "unsigned", width: 8 },
      },
    },
    {
      name: "signature_limbs",
      type: {
        kind: "array",
        length: LIMBS_LEN,
        type: { kind: "integer", sign: "unsigned", width: 128 },
      },
    },
    { name: "jwt_iat", type: { kind: "integer", sign: "unsigned", width: 64 } },
    { name: "public_key_e", type: { kind: "integer", sign: "unsigned", width: 128 } },
    {
      name: "public_key_limbs",
      type: {
        kind: "array",
        length: LIMBS_LEN,
        type: { kind: "integer", sign: "unsigned", width: 128 },
      },
    },
    {
      name: "public_key_redc_limbs",
      type: {
        kind: "array",
        length: LIMBS_LEN,
        type: { kind: "integer", sign: "unsigned", width: 128 },
      },
    },
    { name: "jwk_id", type: { kind: "field" } },
    {
      name: "jwt_nonce",
      type: {
        kind: "array",
        length: JWT_NONCE_LEN,
        type: { kind: "integer", sign: "unsigned", width: 8 },
      },
    },
    {
      name: "email_bytes",
      type: {
        kind: "array",
        length: EMAIL_LEN,
        type: { kind: "integer", sign: "unsigned", width: 8 },
      },
    },
  ],
} as const

export async function prepareJwtFromGoogle(
  jwt: string,
  publicKeyRegistry: PublicKeyRegistry,
): Promise<{ input: JwtInput; subHash: bigint; emailHash: bigint; email: string }> {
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

  const input = {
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
    c_hash: z.string(),
    email: z.string(),
    email_verified: z.boolean(),
    auth_time: z.number(),
    nonce: z.string(),
    nonce_supported: z.boolean(),
  })
  return {
    header: HeaderSchema.parse(header),
    payload: PayloadSchema.parse(payload),
  }
}

/**
 * Calculate c_hash from authorization code
 * c_hash = BASE64URL(leftmost_128_bits(SHA256(authorization_code)))
 */
export function calculateCHash(authorizationCode: string): string {
  const buffer = Buffer.from(authorizationCode)
  const hash = sha256(buffer)
  // Take leftmost 128 bits (16 bytes)
  const leftmost128bits = hash.subarray(0, 16)
  return leftmost128bits.toString("base64url")
}

export async function prepareJwtFromApple(
  authorizationCode: string,
  jwt: string,
  publicKeyRegistry: PublicKeyRegistry,
): Promise<{ input: JwtInput; subHash: bigint; emailHash: bigint; email: string }> {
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

  console.log("payload_json", Base64.toString(payloadBase64Url))

  const sigHex = Base64.toHex(signatureBase64Url)
  const signature_limbs = bnToLimbStrArray(sigHex, Hex.size(sigHex) * 8)

  // recreate the authorization code hash

  const jwtDecoded = decodeAppleJwt(jwt)

  const publicKey = await publicKeyRegistry.getPublicKeyByAppleJwt(jwt)

  const jwt_iat = jwtDecoded.payload.iat

  const sub = jwtDecoded.payload.sub
  const subBytes = stringToFixedByteArray(sub, JWT_SUB_MAX_LEN)
  const subHash = poseidon2Hash(bytesToFields(subBytes))

  const email = jwtDecoded.payload.email
  const emailBytes = stringToFixedByteArray(email, EMAIL_LEN)
  const emailHash = poseidon2Hash(bytesToFields(emailBytes))

  const eBytes = Base64.toBytes(publicKey.e)
  const eBigInt = Bytes.toBigInt(eBytes)
  const jwk_id = publicKey.jwk_id!

  console.log("authorizationCode", authorizationCode)

  const nonceBigint = blockNumberToNoirNonce(jwtDecoded.payload.nonce)

  const c_hash = calculateCHash(authorizationCode)
  console.log("c_hash", c_hash)
  console.log("jwtDecoded.payload.c_hash", jwtDecoded.payload.c_hash)
  assert(c_hash === jwtDecoded.payload.c_hash, "c_hash does not match")

  const input = {
    header_and_payload,
    payload_json,
    signature_limbs,
    jwt_iat,
    public_key_e: eBigInt.toString(),
    public_key_limbs: publicKey.limbs.public_key_limbs,
    public_key_redc_limbs: publicKey.limbs.public_key_redc_limbs,
    jwk_id,
    jwt_nonce: nonceBigint,
    email_bytes: emailBytes,
  }

  return { input, subHash, emailHash, email }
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
  console.log("audBytes", aud + " " + audBytes)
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
