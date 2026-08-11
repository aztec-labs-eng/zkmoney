import { utils } from "@shield-labs/utils"
import { Base64, Bytes, Hex } from "ox"
import { assert } from "ts-essentials"
import { z } from "zod"
import { PublicKeyRegistry } from "./PublicKeyRegistry.js"
import { poseidon2Hash } from "@zkpassport/poseidon2"
import { encodeArguments, FunctionAbi } from "@aztec/aztec.js/abi"
import { Fr } from "@aztec/foundation/curves/bn254"
import { FieldLike } from "@aztec/aztec.js/abi"
import { sha256 } from "@aztec/foundation/crypto/sha256"
import { bnToLimbStrArray } from "./BigNumParamGen.js"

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
  base64_decode_offset: bigint | number
  signature_limbs: (bigint | number)[]
  public_key_e: bigint | number
  public_key_limbs: (bigint | number)[]
  public_key_redc_limbs: (bigint | number)[]
  nonce_preimage: FieldLike
}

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
 * Converts a JwtInput from utils.ts to the test's JwtInput type.
 */
export function encodeJwtInput(input: JwtInput): EncodedJwtInput {
  return {
    header_and_payload: input.header_and_payload.storage.slice(0, input.header_and_payload.len),
    base64_decode_offset: input.base64_decode_offset,
    signature_limbs: input.signature_limbs.map((x) => BigInt(x)),
    public_key_e: BigInt(input.public_key_e),
    public_key_limbs: input.public_key_limbs.map((x) => BigInt(x)),
    public_key_redc_limbs: input.public_key_redc_limbs.map((x) => BigInt(x)),
    nonce_preimage: new Fr(input.nonce_preimage),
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

  const jwtArg = {
    header_and_payload: {
      storage: input.header_and_payload.storage,
      len: input.header_and_payload.len,
    },
    base64_decode_offset: input.base64_decode_offset,
    signature_limbs: input.signature_limbs.map((x) => BigInt(x)),
    public_key_e: BigInt(input.public_key_e),
    public_key_limbs: input.public_key_limbs.map((x) => BigInt(x)),
    public_key_redc_limbs: input.public_key_redc_limbs.map((x) => BigInt(x)),
    nonce_preimage: new Fr(input.nonce_preimage),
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
    { name: "base64_decode_offset", type: { kind: "integer", sign: "unsigned", width: 32 } },
    {
      name: "signature_limbs",
      type: {
        kind: "array",
        length: LIMBS_LEN,
        type: { kind: "integer", sign: "unsigned", width: 128 },
      },
    },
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
    { name: "nonce_preimage", type: { kind: "field" } },
  ],
} as const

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

/** Wrong Google/Apple account for an email-locked paylink — notify the user, don't report. */
export class EmailMismatchError extends Error {
  readonly signedInAs?: string
  /** Plaintext claim email from the link (display hint; commitment is what the contract checks). */
  readonly lockedTo?: string

  constructor(opts?: { signedInAs?: string; lockedTo?: string }) {
    const signedInAs = opts?.signedInAs
    const lockedTo = opts?.lockedTo
    let message =
      "The account you signed in with does not match the email this link is locked to. Sign in with the right account and try again."
    if (lockedTo && signedInAs) {
      message = `This link is locked to ${lockedTo} — you signed in as ${signedInAs}. Sign in with the right account and try again.`
    } else if (lockedTo) {
      message = `This link is locked to ${lockedTo}. Sign in with that account and try again.`
    } else if (signedInAs) {
      message = `This link is locked to a different email — you signed in as ${signedInAs}. Sign in with the right account and try again.`
    }
    super(message)
    this.name = "EmailMismatchError"
    this.signedInAs = signedInAs
    this.lockedTo = lockedTo
    Object.setPrototypeOf(this, EmailMismatchError.prototype)
  }
}

/**
 * Fail fast when the id_token's email can't claim this link: hash(email) must equal the link's
 * commitment. The circuit re-enforces this; the guard only spares a wasted prove.
 * `lockedTo` is the link's plaintext email hint — included in the error so the UI can name it.
 */
export function assertJwtEmailMatchesCommitment(
  jwt: string,
  provider: JwtProvider,
  commitment: FieldLike,
  lockedTo?: string,
): void {
  const { payload } = provider === "google" ? decodeJwt(jwt) : decodeAppleJwt(jwt)
  if (poseidon2HashPackedString(payload.email, EMAIL_LEN) !== BigInt(commitment.toString())) {
    throw new EmailMismatchError({ signedInAs: payload.email, lockedTo })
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
  return fieldToHex(poseidon2HashPackedString(aud, JWT_AUD_MAX_LEN))
}

export function emailToFixedByteArray(email: string): Uint8Array {
  const encoder = new TextEncoder() // UTF-8 encoder
  const encoded = encoder.encode(email) // Encode the email (e.g., 23 bytes for "niallcheetham@gmail.com")
  const fixedArray = new Uint8Array(EMAIL_LEN) // Initializes 64-byte array filled with zeros

  // Copy the encoded email into the fixed array
  fixedArray.set(encoded.slice(0, EMAIL_LEN)) // Truncate if necessary
  return fixedArray
}
